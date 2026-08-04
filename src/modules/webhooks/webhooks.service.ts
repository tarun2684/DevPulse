/**
 * WebhooksService — orchestrates webhook registration, deregistration,
 * signature validation, and delivery health for PRD Module 2.1.
 *
 * Rules enforced:
 * §4.7.1   Every mutating operation writes audit_log in the same transaction.
 * §5.4.3   Platform API calls happen OUTSIDE DB transactions.
 * §8.5.1   All platform calls go through RetryClient (inside platform clients).
 * §11.1.5  Webhook HMAC secrets stored in the vault (secret_ref pointer only in DB).
 * §11.5.1  Webhook signature validated BEFORE any side effect.
 * §12.3    Worker jobs are idempotent — duplicate triggers are no-ops.
 *
 * No ConsentGuard — webhook configuration is workspace-level infrastructure,
 * not individual developer data.
 *
 * Signature verification algorithms:
 *   GitHub:  HMAC-SHA256  → X-Hub-Signature-256: sha256=<hex>
 *   GitLab:  plaintext token comparison → X-Gitlab-Token: <secret>
 */

import crypto                               from 'node:crypto';
import { AppError }                         from '../../shared/errors/codes.js';
import { webhookSecretRef }                 from '../../shared/secrets/vault.js';
import type { DatabaseTransaction }         from '../../shared/db/types.js';
import type { SecretsVault }                from '../../shared/secrets/vault.js';
import type { WorkspaceId, UserId }         from '../../shared/types/branded.js';
import type { IntegrationsRepository, IntegrationId } from '../integrations/integrations.repository.js';
import type { RepositoriesRepository, RepositoryId }  from '../repositories/repositories.repository.js';
import type { AuditRepository }             from '../audit/audit.repository.js';
import type { GitHubClient }                from '../integrations/github.client.js';
import type { GitLabClient }                from '../integrations/gitlab.client.js';
import type { WebhooksRepository, WebhookId, WebhookRow } from './webhooks.repository.js';
import type { WebhookResponse, WebhookFailureResponse } from './webhooks.schemas.js';

/** Maximum registration attempts before a webhook is marked 'failed'. */
const MAX_REGISTRATION_ATTEMPTS = 3;

export class WebhooksService {
  constructor(
    private readonly webhooksRepo:      WebhooksRepository,
    private readonly reposRepo:         RepositoriesRepository,
    private readonly integrationsRepo:  IntegrationsRepository,
    private readonly auditRepo:         AuditRepository,
    private readonly vault:             SecretsVault,
    private readonly githubClient:      GitHubClient,
    private readonly gitlabClient:      GitLabClient,
    private readonly withTransaction:   DatabaseTransaction,
    private readonly webhookDeliveryUrl: string,  // base URL, e.g. https://api.devpulse.io/api/v1
  ) {}

  // ──────────────────────────────────────────────────────────────────────────
  // Provisioning — called when admin sets monitored = true
  // ──────────────────────────────────────────────────────────────────────────

  /**
   * Creates a webhook row (status: pending) and enqueues registration.
   * Idempotent: if an active webhook already exists for the repo, returns it.
   *
   * Called by RepositoriesService when monitored transitions to true.
   *
   * @example
   * const wh = await service.provision(repoId, workspaceId, actorUserId);
   */
  async provision(
    repositoryId: RepositoryId,
    workspaceId:  WorkspaceId,
    actorUserId:  UserId,
  ): Promise<WebhookResponse> {
    // Idempotency: return existing active webhook
    const existing = await this.webhooksRepo.findByRepository(repositoryId);
    if (existing && existing.registration_status !== 'failed' && existing.registration_status !== 'deregistered') {
      return this.#toResponse(existing);
    }

    const repo = await this.reposRepo.findById(repositoryId, workspaceId);
    if (!repo) throw new AppError('REPOSITORY_NOT_FOUND');

    const integration = await this.integrationsRepo.findById(repo.integration_id, workspaceId);
    if (!integration) throw new AppError('INTEGRATION_NOT_FOUND');
    if (integration.health === 'disconnected') throw new AppError('INTEGRATION_DISCONNECTED');

    // Pre-generate IDs so vault key is deterministic before the TX opens
    const webhookId = crypto.randomUUID() as WebhookId;
    const secretRef = webhookSecretRef(workspaceId as string, webhookId);
    const secret    = crypto.randomBytes(32).toString('hex');

    // Store secret in vault BEFORE opening DB transaction (Rules §5.4.3)
    await this.vault.store(secretRef, secret);

    const deliveryUrl = this.#buildDeliveryUrl(repo.platform, repositoryId);

    const webhook = await this.withTransaction(async (tx) => {
      // If there's a failed/deregistered webhook, reset it rather than creating a new row
      if (existing) {
        const reset = await this.webhooksRepo.resetToPending(existing.id, tx);
        if (reset) {
          await this.auditRepo.insert({
            workspaceId, actorUserId,
            actionType: 'webhook.reset_to_pending',
            targetType: 'webhook',
            targetId:   existing.id,
            priorState: { registration_status: existing.registration_status },
            newState:   { registration_status: 'pending' },
            metadata:   { repository_id: repositoryId, platform: repo.platform },
          }, tx);
          return reset;
        }
      }

      const row = await this.webhooksRepo.insert(
        { id: webhookId, workspaceId, repositoryId, integrationId: repo.integration_id, deliveryUrl, secretRef },
        tx,
      );

      await this.auditRepo.insert({
        workspaceId, actorUserId,
        actionType: 'webhook.provisioned',
        targetType: 'webhook',
        targetId:   row.id,
        priorState: null,
        newState:   { registration_status: 'pending', repository_id: repositoryId },
        metadata:   { repository_id: repositoryId, platform: repo.platform },
      }, tx);

      return row;
    });

    // Note: the BullMQ job is enqueued by the caller (RepositoriesService) or
    // by the webhook-registration worker polling for pending rows.
    // We do NOT enqueue here to keep this service free of queue dependencies.

    return this.#toResponse(webhook);
  }

  // ──────────────────────────────────────────────────────────────────────────
  // Registration — called by the BullMQ worker
  // ──────────────────────────────────────────────────────────────────────────

  /**
   * Attempts to register a webhook on the platform.
   * Returns true on success, false when the attempt fails (worker handles retry).
   *
   * Called by WebhookRegistrationWorker.  Not an API endpoint.
   *
   * Rules §5.4.3: platform call happens OUTSIDE the TX.
   */
  async attemptRegistration(webhookId: WebhookId): Promise<boolean> {
    // Step 1: claim the row (optimistic lock — prevents concurrent workers)
    const claimed = await this.withTransaction(async (tx) =>
      this.webhooksRepo.claimForRegistration(webhookId, tx),
    );
    if (!claimed) return false; // already claimed or no longer pending

    const repo = await this.reposRepo.findById(claimed.repository_id, claimed.workspace_id);
    if (!repo) {
      await this.#failRegistration(claimed, 'Repository not found after claiming webhook');
      return false;
    }

    const integration = await this.integrationsRepo.findById(claimed.integration_id, claimed.workspace_id);
    if (!integration || integration.health === 'disconnected') {
      await this.#failRegistration(claimed, 'Integration not found or disconnected');
      return false;
    }

    // Step 2: retrieve secret and token from vault (outside TX — I/O rule)
    let secret: string;
    let token:  string;
    try {
      [secret, token] = await Promise.all([
        this.vault.retrieve(claimed.secret_ref),
        this.vault.retrieve(integration.token_ref),
      ]);
    } catch (err) {
      await this.#failRegistration(claimed, `Vault retrieve failed: ${(err as Error).message}`);
      return false;
    }

    // Step 3: call the platform API (outside TX — I/O rule)
    let externalWebhookId: string;
    try {
      if (integration.platform === 'github') {
        externalWebhookId = await this.githubClient.registerWebhook(
          token, repo.name, secret, claimed.delivery_url,
        );
      } else {
        externalWebhookId = await this.gitlabClient.registerWebhook(
          token, integration.token_type, Number(repo.external_id), secret, claimed.delivery_url,
        );
      }
    } catch (err) {
      await this.#failRegistration(claimed, `Platform API error: ${(err as Error).message}`);
      return false;
    }

    // Step 4: persist success + write audit in one TX
    await this.withTransaction(async (tx) => {
      await this.webhooksRepo.markRegistered(webhookId, externalWebhookId, tx);

      await this.auditRepo.insert({
        workspaceId:  claimed.workspace_id,
        actorUserId:  'system' as UserId,
        actionType:   'webhook.registered',
        targetType:   'webhook',
        targetId:     webhookId,
        priorState:   { registration_status: 'registering' },
        newState:     { registration_status: 'registered', external_webhook_id: externalWebhookId },
        metadata:     { platform: integration.platform, repository: repo.name },
      }, tx);
    });

    return true;
  }

  /**
   * Called when a registration attempt fails.
   * Logs the failure, applies retry/fail logic based on attempt count.
   */
  async #failRegistration(webhook: WebhookRow, reason: string): Promise<void> {
    await this.webhooksRepo.insertFailure({
      workspaceId:     webhook.workspace_id,
      repositoryId:    webhook.repository_id,
      webhookId:       webhook.id,
      failureType:     'registration',
      platformStatus:  null,
      errorMessage:    reason,
      attemptNumber:   webhook.registration_attempts - 1,
      platformEventId: null,
    });

    await this.withTransaction(async (tx) => {
      const updated = await this.webhooksRepo.markRegistrationFailed(
        webhook.id, webhook.registration_attempts, MAX_REGISTRATION_ATTEMPTS, tx,
      );

      if (updated?.registration_status === 'failed') {
        // Update repository health badge to 'failed'
        await this.#updateRepositoryHealth(webhook.repository_id, 'failed', tx);

        await this.auditRepo.insert({
          workspaceId:  webhook.workspace_id,
          actorUserId:  'system' as UserId,
          actionType:   'webhook.registration_failed',
          targetType:   'webhook',
          targetId:     webhook.id,
          priorState:   { registration_status: 'registering' },
          newState:     { registration_status: 'failed', reason },
          metadata:     { repository_id: webhook.repository_id, attempts: webhook.registration_attempts },
        }, tx);
      }
    });
  }

  // ──────────────────────────────────────────────────────────────────────────
  // Deregistration — called on monitored=false or integration disconnect
  // ──────────────────────────────────────────────────────────────────────────

  /**
   * Deregisters a webhook from the platform and marks it 'deregistered' in DB.
   * Best-effort: if the platform call fails (e.g. hook already gone), we still
   * mark it deregistered so the UI is consistent.
   *
   * @example deregister on unmonitor
   * await service.deregister(webhookId, workspaceId, actorUserId);
   */
  async deregister(
    webhookId:   WebhookId,
    workspaceId: WorkspaceId,
    actorUserId: UserId,
  ): Promise<void> {
    const webhook = await this.webhooksRepo.findById(webhookId, workspaceId);
    if (!webhook) return; // already gone
    if (webhook.registration_status === 'deregistered') return; // idempotent

    const integration = await this.integrationsRepo.findById(webhook.integration_id, workspaceId);
    const repo        = await this.reposRepo.findById(webhook.repository_id, workspaceId);

    // Attempt platform deregistration if we have a hook ID and a live integration
    if (webhook.external_webhook_id && integration && integration.health !== 'disconnected' && repo) {
      try {
        const token = await this.vault.retrieve(integration.token_ref);

        if (integration.platform === 'github') {
          await this.githubClient.deregisterWebhook(token, repo.name, webhook.external_webhook_id);
        } else {
          await this.gitlabClient.deregisterWebhook(
            token, integration.token_type,
            Number(repo.external_id), webhook.external_webhook_id,
          );
        }
      } catch (err) {
        // Log the failure but proceed — the DB must still be updated
        await this.webhooksRepo.insertFailure({
          workspaceId,
          repositoryId:    webhook.repository_id,
          webhookId:       webhook.id,
          failureType:     'deregistration',
          platformStatus:  null,
          errorMessage:    `Deregistration call failed: ${(err as Error).message}`,
          attemptNumber:   0,
          platformEventId: null,
        });
      }
    }

    // Mark deregistered + audit in one TX (success regardless of platform call)
    await this.withTransaction(async (tx) => {
      await this.webhooksRepo.markDeregistered(webhookId, tx);

      await this.auditRepo.insert({
        workspaceId, actorUserId,
        actionType: 'webhook.deregistered',
        targetType: 'webhook',
        targetId:   webhookId,
        priorState: { registration_status: webhook.registration_status },
        newState:   { registration_status: 'deregistered' },
        metadata:   { repository_id: webhook.repository_id },
      }, tx);
    });
  }

  /**
   * Deregisters all webhooks for an integration.
   * Called by IntegrationsService.disconnect().
   */
  async deregisterAllForIntegration(
    integrationId: IntegrationId,
    workspaceId:   WorkspaceId,
    actorUserId:   UserId,
  ): Promise<void> {
    const webhooks = await this.webhooksRepo.listForIntegration(integrationId);
    for (const wh of webhooks) {
      await this.deregister(wh.id, workspaceId, actorUserId);
    }
  }

  // ──────────────────────────────────────────────────────────────────────────
  // Signature validation — called at the receiver before any processing
  // ──────────────────────────────────────────────────────────────────────────

  /**
   * Validates the GitHub webhook HMAC-SHA256 signature.
   *
   * Rules §11.5.1: Signature is validated BEFORE any side effect.
   *               Failure returns WEBHOOK_SECRET_INVALID and logs to failures.
   *
   * @param rawBody    The raw request body Buffer (must not be parsed first).
   * @param signature  The value of X-Hub-Signature-256 header (e.g. "sha256=abc...")
   * @param webhookId  The webhook row's ID (used to retrieve the secret from vault).
   */
  async verifyGithubSignature(
    rawBody:    Buffer,
    signature:  string,
    webhookId:  WebhookId,
    workspaceId: WorkspaceId,
    repositoryId: RepositoryId,
  ): Promise<void> {
    if (!signature.startsWith('sha256=')) {
      await this.#logSignatureFailure(webhookId, workspaceId, repositoryId, 'Missing sha256= prefix');
      throw new AppError('WEBHOOK_SECRET_INVALID', { platform: 'github' });
    }

    const webhook = await this.webhooksRepo.findById(webhookId, workspaceId);
    if (!webhook || webhook.registration_status !== 'registered') {
      throw new AppError('WEBHOOK_NOT_FOUND');
    }

    const secret   = await this.vault.retrieve(webhook.secret_ref);
    const expected = 'sha256=' + crypto.createHmac('sha256', secret).update(rawBody).digest('hex');

    // Timing-safe comparison (Rules §11.5.1)
    const sigBuffer      = Buffer.from(signature);
    const expectedBuffer = Buffer.from(expected);
    const valid = sigBuffer.length === expectedBuffer.length
      && crypto.timingSafeEqual(sigBuffer, expectedBuffer);

    if (!valid) {
      await this.#logSignatureFailure(webhookId, workspaceId, repositoryId, 'HMAC mismatch');
      throw new AppError('WEBHOOK_SECRET_INVALID', { platform: 'github' });
    }
  }

  /**
   * Validates the GitLab webhook token.
   * GitLab sends the plaintext secret in X-Gitlab-Token.
   *
   * Rules §11.5.1: Token compared with timing-safe equal before processing.
   */
  async verifyGitlabToken(
    incomingToken: string,
    webhookId:     WebhookId,
    workspaceId:   WorkspaceId,
    repositoryId:  RepositoryId,
  ): Promise<void> {
    const webhook = await this.webhooksRepo.findById(webhookId, workspaceId);
    if (!webhook || webhook.registration_status !== 'registered') {
      throw new AppError('WEBHOOK_NOT_FOUND');
    }

    const secret = await this.vault.retrieve(webhook.secret_ref);

    const tokenBuf    = Buffer.from(incomingToken);
    const secretBuf   = Buffer.from(secret);
    const valid = tokenBuf.length === secretBuf.length
      && crypto.timingSafeEqual(tokenBuf, secretBuf);

    if (!valid) {
      await this.#logSignatureFailure(webhookId, workspaceId, repositoryId, 'Token mismatch');
      throw new AppError('WEBHOOK_SECRET_INVALID', { platform: 'gitlab' });
    }
  }

  /**
   * Records delivery success from the receiver.
   * Updates delivery_health + consecutive_failures counter.
   */
  async recordDeliverySuccess(webhookId: WebhookId): Promise<void> {
    await this.webhooksRepo.recordDelivery(webhookId, true);
  }

  /**
   * Records delivery failure from the receiver.
   * Updates health badge: ≥3 consecutive → degraded; ≥10 → failed.
   * Also updates repositories.health for the integration management badge.
   */
  async recordDeliveryFailure(
    webhookId:    WebhookId,
    workspaceId:  WorkspaceId,
    repositoryId: RepositoryId,
    reason:       string,
    platformEventId: string | null,
  ): Promise<void> {
    await this.webhooksRepo.recordDelivery(webhookId, false);

    await this.webhooksRepo.insertFailure({
      workspaceId,
      repositoryId,
      webhookId,
      failureType:     'delivery',
      platformStatus:  null,
      errorMessage:    reason,
      attemptNumber:   0,
      platformEventId,
    });

    // Re-read to get updated consecutive_failures
    const updated = await this.webhooksRepo.findById(webhookId, workspaceId);
    if (!updated) return;

    if (updated.delivery_health === 'failed') {
      await this.withTransaction(async (tx) =>
        this.#updateRepositoryHealth(repositoryId, 'failed', tx),
      );
    } else if (updated.delivery_health === 'degraded') {
      await this.withTransaction(async (tx) =>
        this.#updateRepositoryHealth(repositoryId, 'degraded', tx),
      );
    }
  }

  // ──────────────────────────────────────────────────────────────────────────
  // Admin resync
  // ──────────────────────────────────────────────────────────────────────────

  /**
   * Triggers a re-registration attempt for a repository's webhook.
   * Returns 'already_registered' when the webhook is healthy.
   * Resets to 'pending' when the webhook is failed/deregistered.
   */
  async triggerResync(
    repositoryId: RepositoryId,
    workspaceId:  WorkspaceId,
    actorUserId:  UserId,
  ): Promise<{ webhookId: string; status: 'queued' | 'already_registered' }> {
    const webhook = await this.webhooksRepo.findByRepository(repositoryId);
    if (!webhook) {
      // No webhook at all — provision one
      const result = await this.provision(repositoryId, workspaceId, actorUserId);
      return { webhookId: result.id, status: 'queued' };
    }

    if (webhook.registration_status === 'registered' && webhook.delivery_health === 'healthy') {
      return { webhookId: webhook.id as string, status: 'already_registered' };
    }

    await this.withTransaction(async (tx) => {
      await this.webhooksRepo.resetToPending(webhook.id, tx);

      await this.auditRepo.insert({
        workspaceId, actorUserId,
        actionType: 'webhook.resync_triggered',
        targetType: 'webhook',
        targetId:   webhook.id,
        priorState: { registration_status: webhook.registration_status },
        newState:   { registration_status: 'pending' },
        metadata:   { repository_id: repositoryId },
      }, tx);
    });

    return { webhookId: webhook.id as string, status: 'queued' };
  }

  // ──────────────────────────────────────────────────────────────────────────
  // List / read
  // ──────────────────────────────────────────────────────────────────────────

  async listForRepository(
    repositoryId: RepositoryId,
    workspaceId:  WorkspaceId,
  ): Promise<WebhookResponse[]> {
    const rows = await this.webhooksRepo.listForWorkspace(workspaceId);
    return rows
      .filter(r => (r.repository_id as string) === (repositoryId as string))
      .map(r => this.#toResponse(r));
  }

  async listFailuresForRepository(
    repositoryId: RepositoryId,
    pageSize:     number,
  ): Promise<WebhookFailureResponse[]> {
    const rows = await this.webhooksRepo.listFailuresForRepository(repositoryId, pageSize);
    return rows.map(r => ({
      id:               String(r.id),
      failure_type:     r.failure_type as WebhookFailureResponse['failure_type'],
      platform_status:  r.platform_status,
      error_message:    r.error_message,
      attempt_number:   r.attempt_number,
      platform_event_id: r.platform_event_id,
      created_at:       r.created_at.toISOString(),
    }));
  }

  // ──────────────────────────────────────────────────────────────────────────
  // Private helpers
  // ──────────────────────────────────────────────────────────────────────────

  #buildDeliveryUrl(platform: 'github' | 'gitlab', repositoryId: RepositoryId): string {
    // The delivery URL embeds the repository ID so the receiver can look up the webhook.
    // This is a stable, non-guessable path because the repository ID is a UUID.
    return `${this.webhookDeliveryUrl}/webhooks/${platform}/${repositoryId as string}`;
  }

  async #updateRepositoryHealth(
    repositoryId: RepositoryId,
    health:       'healthy' | 'degraded' | 'failed',
    tx:           import('../../shared/db/types.js').DatabaseClient,
  ): Promise<void> {
    await tx.query(
      `UPDATE repositories SET health = $2::text, updated_at = now() WHERE id = $1::uuid`,
      [repositoryId, health],
    );
  }

  async #logSignatureFailure(
    webhookId:    WebhookId,
    workspaceId:  WorkspaceId,
    repositoryId: RepositoryId,
    reason:       string,
  ): Promise<void> {
    await this.webhooksRepo.insertFailure({
      workspaceId,
      repositoryId,
      webhookId,
      failureType:     'signature_invalid',
      platformStatus:  null,
      errorMessage:    `HMAC validation failed: ${reason}`,
      attemptNumber:   0,
      platformEventId: null,
    });
    // Also increment delivery failure counter
    await this.webhooksRepo.recordDelivery(webhookId, false);
  }

  #toResponse(row: WebhookRow): WebhookResponse {
    return {
      id:                    row.id as string,
      workspace_id:          row.workspace_id as string,
      repository_id:         row.repository_id as string,
      integration_id:        row.integration_id as string,
      external_webhook_id:   row.external_webhook_id,
      delivery_url:          row.delivery_url,
      registration_status:   row.registration_status,
      registration_attempts: row.registration_attempts,
      last_attempt_at:       row.last_attempt_at?.toISOString()  ?? null,
      retry_after:           row.retry_after?.toISOString()       ?? null,
      delivery_health:       row.delivery_health,
      consecutive_failures:  row.consecutive_failures,
      last_delivery_at:      row.last_delivery_at?.toISOString() ?? null,
      last_failure_at:       row.last_failure_at?.toISOString()  ?? null,
      created_at:            row.created_at.toISOString(),
      updated_at:            row.updated_at.toISOString(),
    };
  }
}
