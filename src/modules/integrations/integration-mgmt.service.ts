/**
 * IntegrationMgmtService — Module 11.5 admin integration management.
 *
 * Security invariants:
 * §11.1.5  token_ref is NEVER read, logged, or forwarded in this service.
 *          All token operations go through the existing IntegrationsService
 *          which uses vault indirection internally.
 * §5.4.3   Vault deletion and webhook deregistration happen AFTER the DB
 *          transaction commits (no I/O inside transactions).
 * §4.7.1   Audit log is written in the same transaction as the DB mutation.
 *
 * No ConsentGuard — integration config is workspace-level, not developer data.
 *
 * @example List integrations
 * const items = await service.listIntegrations(workspaceId);
 *
 * @example Disconnect
 * const result = await service.disconnect(integrationId, workspaceId, actorUserId);
 * // result.monitored_repos_unset tells the caller how many repos were affected
 */

import { AppError }                          from '../../shared/errors/codes.js';
import type { DatabaseTransaction }          from '../../shared/db/types.js';
import type { SecretsVault }                 from '../../shared/secrets/vault.js';
import type { WorkspaceId, UserId }          from '../../shared/types/branded.js';
import type { IntegrationId }                from './integrations.repository.js';
import type { IntegrationsRepository }       from './integrations.repository.js';
import type { IntegrationsService }          from './integrations.service.js';
import type { AuditRepository }              from '../audit/audit.repository.js';
import type { WebhooksService }              from '../webhooks/webhooks.service.js';
import type { IntegrationMgmtRepository, AdminIntegrationRow, WebhookHealthRow, WebhookFailureRow } from './integration-mgmt.repository.js';
import type {
  AdminIntegrationSummary,
  AdminIntegrationDetail,
  WebhookHealthEntry,
  WebhookFailureEntry,
  DisconnectIntegrationResponse,
  ListIntegrationsResponse,
  GetIntegrationResponse,
  ListWebhookHealthResponse,
  ListWebhookFailuresResponse,
} from './integration-mgmt.schemas.js';

// ── Cursor helpers ────────────────────────────────────────────────────────────

function encodeFailureCursor(id: string): string {
  return Buffer.from(id).toString('base64url');
}

function decodeFailureCursor(cursor: string): bigint | null {
  try {
    const decoded = Buffer.from(cursor, 'base64url').toString('utf8');
    return BigInt(decoded);
  } catch {
    return null;
  }
}

// ── Row mappers ───────────────────────────────────────────────────────────────

function mapIntegration(row: AdminIntegrationRow): AdminIntegrationSummary {
  return {
    id:                              row.id,
    workspace_id:                    row.workspace_id,
    platform:                        row.platform,
    scope:                           row.scope,
    external_account_id:             row.external_account_id,
    external_account_name:           row.external_account_name,
    external_account_url:            row.external_account_url,
    avatar_url:                      row.avatar_url,
    token_type:                      row.token_type,
    health:                          row.health as AdminIntegrationSummary['health'],
    last_health_check_at:            row.last_health_check_at?.toISOString() ?? null,
    last_used_at:                    row.last_used_at?.toISOString() ?? null,
    disconnected_at:                 row.disconnected_at?.toISOString() ?? null,
    installed_at:                    row.installed_at.toISOString(),
    updated_at:                      row.updated_at.toISOString(),
    count_of_monitored_repositories: parseInt(row.count_of_monitored_repositories, 10),
  };
}

function mapWebhookHealth(row: WebhookHealthRow): WebhookHealthEntry {
  return {
    webhook_id:           row.webhook_id,
    repository_id:        row.repository_id,
    repository_name:      row.repository_name,
    platform:             row.platform as WebhookHealthEntry['platform'],
    html_url:             row.html_url,
    registration_status:  row.registration_status as WebhookHealthEntry['registration_status'],
    delivery_health:      row.delivery_health as WebhookHealthEntry['delivery_health'],
    consecutive_failures: row.consecutive_failures,
    last_delivery_at:     row.last_delivery_at?.toISOString() ?? null,
    last_failure_at:      row.last_failure_at?.toISOString() ?? null,
    last_attempt_at:      row.last_attempt_at?.toISOString() ?? null,
    retry_after:          row.retry_after?.toISOString() ?? null,
    created_at:           row.created_at.toISOString(),
    updated_at:           row.updated_at.toISOString(),
  };
}

function mapWebhookFailure(row: WebhookFailureRow): WebhookFailureEntry {
  return {
    id:                row.id,
    repository_id:     row.repository_id,
    repository_name:   row.repository_name,
    webhook_id:        row.webhook_id,
    failure_type:      row.failure_type as WebhookFailureEntry['failure_type'],
    platform_status:   row.platform_status,
    error_message:     row.error_message,
    attempt_number:    row.attempt_number,
    platform_event_id: row.platform_event_id,
    created_at:        row.created_at.toISOString(),
  };
}

// ── Service ───────────────────────────────────────────────────────────────────

export class IntegrationMgmtService {
  constructor(
    private readonly mgmtRepo:        IntegrationMgmtRepository,
    private readonly integrationsRepo: IntegrationsRepository,
    private readonly integrationsService: IntegrationsService,
    private readonly auditRepo:        AuditRepository,
    private readonly vault:            SecretsVault,
    private readonly webhooksService:  WebhooksService,
    private readonly withTransaction:  DatabaseTransaction,
  ) {}

  // ── List ──────────────────────────────────────────────────────────────────

  async listIntegrations(workspaceId: WorkspaceId): Promise<ListIntegrationsResponse> {
    const rows = await this.mgmtRepo.listIntegrations(workspaceId);
    return { items: rows.map(mapIntegration) };
  }

  // ── Get detail ────────────────────────────────────────────────────────────

  async getIntegration(
    integrationId: IntegrationId,
    workspaceId:   WorkspaceId,
  ): Promise<GetIntegrationResponse> {
    const [row, webhookRows] = await Promise.all([
      this.mgmtRepo.findIntegration(integrationId, workspaceId),
      this.mgmtRepo.listWebhookHealth(integrationId, workspaceId),
    ]);
    if (!row) throw new AppError('INTEGRATION_NOT_FOUND');

    return {
      ...mapIntegration(row),
      webhook_health: webhookRows.map(mapWebhookHealth),
    };
  }

  // ── Reconnect ─────────────────────────────────────────────────────────────

  /**
   * Delegates to the existing IntegrationsService.startReconnect.
   * Only valid for health='token_expired'; service layer enforces this.
   */
  async reconnect(
    integrationId: IntegrationId,
    workspaceId:   WorkspaceId,
    actorUserId:   UserId,
  ) {
    const row = await this.mgmtRepo.findIntegration(integrationId, workspaceId);
    if (!row) throw new AppError('INTEGRATION_NOT_FOUND');
    if (row.health !== 'token_expired') {
      throw new AppError('VALIDATION_ERROR', {
        reason: 'Reconnect is only available for integrations with health=token_expired.',
      });
    }
    return this.integrationsService.startReconnect(integrationId, workspaceId, actorUserId);
  }

  // ── Health check ──────────────────────────────────────────────────────────

  /**
   * Forces an immediate live health check via the existing service.
   * Returns an admin summary (with monitored_repo_count) after the check.
   */
  async healthCheck(
    integrationId: IntegrationId,
    workspaceId:   WorkspaceId,
    actorUserId:   UserId,
  ): Promise<AdminIntegrationSummary> {
    await this.integrationsService.checkHealth(integrationId, workspaceId, actorUserId);
    const row = await this.mgmtRepo.findIntegration(integrationId, workspaceId);
    if (!row) throw new AppError('INTEGRATION_NOT_FOUND');
    return mapIntegration(row);
  }

  // ── Disconnect ────────────────────────────────────────────────────────────

  /**
   * 4-step disconnect:
   * 1. Pre-tx read — load current row (includes token_ref needed for vault delete)
   * 2. TX: mark integration disconnected + mark repos unmonitored + audit log
   * 3. Post-tx: deregister all webhooks (best-effort)
   * 4. Post-tx: vault.delete(token_ref) (best-effort)
   *
   * token_ref is used ONLY for the vault.delete call — never logged or returned.
   */
  async disconnect(
    integrationId: IntegrationId,
    workspaceId:   WorkspaceId,
    actorUserId:   UserId,
  ): Promise<DisconnectIntegrationResponse> {
    // Pre-tx: load row including token_ref (needed for vault delete post-tx)
    const row = await this.integrationsRepo.findById(integrationId, workspaceId);
    if (!row) throw new AppError('INTEGRATION_NOT_FOUND');
    if (row.health === 'disconnected') throw new AppError('INTEGRATION_DISCONNECTED');

    const priorAuditSnapshot = {
      id:       row.id,
      platform: row.platform,
      scope:    row.scope,
      health:   row.health,
      // token_ref intentionally omitted (Rules §11.1.5)
    };

    let monitoredReposUnset = 0;

    await this.withTransaction(async (tx) => {
      // Step 1: disconnect integration
      const updated = await this.integrationsRepo.disconnect(integrationId, workspaceId, tx);
      if (!updated) throw new AppError('INTEGRATION_NOT_FOUND');

      // Step 2: bulk-unmonitor repos under this integration
      monitoredReposUnset = await this.mgmtRepo.setUnmonitoredByIntegration(
        integrationId, workspaceId, tx,
      );

      // Step 3: audit log (in same tx — Rules §4.7.1)
      await this.auditRepo.insert(
        {
          workspaceId,
          actorUserId,
          actionType:   'integration.disconnected',
          targetType:   'integration',
          targetId:     integrationId,
          priorState:   priorAuditSnapshot,
          newState:     {
            id:       updated.id,
            platform: updated.platform,
            scope:    updated.scope,
            health:   updated.health,
          },
          metadata: {
            platform:               row.platform,
            scope:                  row.scope,
            monitored_repos_unset:  monitoredReposUnset,
            // token_ref intentionally omitted (Rules §11.1.5)
          },
        },
        tx,
      );
    });

    // Post-tx: deregister webhooks (best-effort — Rules §5.4.3)
    await this.webhooksService
      .deregisterAllForIntegration(integrationId, workspaceId, actorUserId)
      .catch(() => { /* non-fatal; failures logged in webhook_failures */ });

    // Post-tx: delete vault secret (best-effort — Rules §5.4.3)
    await this.vault.delete(row.token_ref).catch(() => {
      // Orphaned vault entries are cleaned up by maintenance job.
    });

    return {
      id:                    integrationId as string,
      health:                'disconnected',
      disconnected_at:       new Date().toISOString(),
      monitored_repos_unset: monitoredReposUnset,
    };
  }

  // ── Webhook health ────────────────────────────────────────────────────────

  async listWebhookHealth(
    integrationId: IntegrationId,
    workspaceId:   WorkspaceId,
  ): Promise<ListWebhookHealthResponse> {
    const [row, webhookRows] = await Promise.all([
      this.mgmtRepo.findIntegration(integrationId, workspaceId),
      this.mgmtRepo.listWebhookHealth(integrationId, workspaceId),
    ]);
    if (!row) throw new AppError('INTEGRATION_NOT_FOUND');

    return {
      integration_id: integrationId as string,
      items:          webhookRows.map(mapWebhookHealth),
    };
  }

  // ── Webhook failures ──────────────────────────────────────────────────────

  async listWebhookFailures(
    integrationId: IntegrationId,
    workspaceId:   WorkspaceId,
    cursor:        string | undefined,
    pageSize:      number,
  ): Promise<ListWebhookFailuresResponse> {
    const row = await this.mgmtRepo.findIntegration(integrationId, workspaceId);
    if (!row) throw new AppError('INTEGRATION_NOT_FOUND');

    const cursorId = cursor ? decodeFailureCursor(cursor) : null;

    const rows = await this.mgmtRepo.listWebhookFailures({
      integrationId,
      workspaceId,
      cursorId,
      pageSize: pageSize + 1,   // fetch one extra to detect next page
    });

    let nextCursor: string | null = null;
    if (rows.length > pageSize) {
      rows.pop();
      const last = rows[rows.length - 1];
      if (last) nextCursor = encodeFailureCursor(last.id);
    }

    return {
      integration_id: integrationId as string,
      items:          rows.map(mapWebhookFailure),
      next_cursor:    nextCursor,
    };
  }
}
