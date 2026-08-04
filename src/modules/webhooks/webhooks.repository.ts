/**
 * WebhooksRepository — reads and writes the webhooks and webhook_failures tables.
 *
 * No business logic (Rules §7.8).  No ConsentGuard — webhook state is
 * workspace-level infrastructure, not individual developer data.
 *
 * Rules §5.1.1  All SQL is inline strings here (not .sql files) only because
 *               pgtyped setup is Phase 0 scaffolding and these are the first
 *               webhook queries.  They follow all parameterisation rules.
 */

import type { DatabaseClient } from '../../shared/db/types.js';
import type { WorkspaceId }    from '../../shared/types/branded.js';
import type { RepositoryId }   from '../repositories/repositories.repository.js';
import type { IntegrationId }  from '../integrations/integrations.repository.js';

export type WebhookId = string & { readonly __brand: 'WebhookId' };

export type RegistrationStatus =
  | 'pending'
  | 'registering'
  | 'registered'
  | 'failed'
  | 'deregistered';

export type DeliveryHealth = 'healthy' | 'degraded' | 'failed';

export interface WebhookRow {
  id:                    WebhookId;
  workspace_id:          WorkspaceId;
  repository_id:         RepositoryId;
  integration_id:        IntegrationId;
  external_webhook_id:   string | null;
  delivery_url:          string;
  secret_ref:            string;             // vault path — INTERNAL, never in responses
  registration_status:   RegistrationStatus;
  registration_attempts: number;
  last_attempt_at:       Date | null;
  retry_after:           Date | null;
  delivery_health:       DeliveryHealth;
  consecutive_failures:  number;
  last_delivery_at:      Date | null;
  last_failure_at:       Date | null;
  created_at:            Date;
  updated_at:            Date;
}

// ---------------------------------------------------------------------------
// Insert
// ---------------------------------------------------------------------------

export interface InsertWebhookInput {
  id:            WebhookId;
  workspaceId:   WorkspaceId;
  repositoryId:  RepositoryId;
  integrationId: IntegrationId;
  deliveryUrl:   string;
  secretRef:     string;
}

export class WebhooksRepository {
  constructor(private readonly db: DatabaseClient) {}

  /**
   * Inserts a new webhook row in 'pending' status.
   * Called inside the transaction that also writes the audit_log entry.
   */
  async insert(input: InsertWebhookInput, tx: DatabaseClient): Promise<WebhookRow> {
    const { rows } = await tx.query<WebhookRow>(
      `INSERT INTO webhooks
         (id, workspace_id, repository_id, integration_id,
          delivery_url, secret_ref,
          registration_status, registration_attempts)
       VALUES ($1::uuid,$2::uuid,$3::uuid,$4::uuid,$5::text,$6::text,'pending',0)
       RETURNING id, workspace_id, repository_id, integration_id,
                 external_webhook_id, delivery_url, secret_ref,
                 registration_status, registration_attempts,
                 last_attempt_at, retry_after,
                 delivery_health, consecutive_failures,
                 last_delivery_at, last_failure_at,
                 created_at, updated_at`,
      [
        input.id, input.workspaceId, input.repositoryId,
        input.integrationId, input.deliveryUrl, input.secretRef,
      ],
    );
    const row = rows[0];
    if (!row) throw new Error('insert_webhook returned no rows');
    return row;
  }

  // ---------------------------------------------------------------------------
  // Reads
  // ---------------------------------------------------------------------------

  /** Find by primary key. */
  async findById(id: WebhookId, workspaceId: WorkspaceId, client: DatabaseClient = this.db): Promise<WebhookRow | null> {
    const { rows } = await client.query<WebhookRow>(
      `SELECT id, workspace_id, repository_id, integration_id,
              external_webhook_id, delivery_url, secret_ref,
              registration_status, registration_attempts,
              last_attempt_at, retry_after,
              delivery_health, consecutive_failures,
              last_delivery_at, last_failure_at,
              created_at, updated_at
       FROM webhooks
       WHERE id = $1::uuid AND workspace_id = $2::uuid`,
      [id, workspaceId],
    );
    return rows[0] ?? null;
  }

  /**
   * Find the active webhook for a repository.
   * Returns NULL when the repo has no registered (or pending) webhook.
   */
  async findByRepository(repositoryId: RepositoryId, client: DatabaseClient = this.db): Promise<WebhookRow | null> {
    const { rows } = await client.query<WebhookRow>(
      `SELECT id, workspace_id, repository_id, integration_id,
              external_webhook_id, delivery_url, secret_ref,
              registration_status, registration_attempts,
              last_attempt_at, retry_after,
              delivery_health, consecutive_failures,
              last_delivery_at, last_failure_at,
              created_at, updated_at
       FROM webhooks
       WHERE repository_id = $1::uuid
         AND registration_status NOT IN ('deregistered', 'failed')
       LIMIT 1`,
      [repositoryId],
    );
    return rows[0] ?? null;
  }

  /**
   * Find webhook by secret_ref for signature validation at the receiver.
   * secret_ref is a vault key path; the receiver resolves it from the vault and
   * uses it to verify the incoming HMAC.  This lookup resolves the webhook row
   * from the repository ID that arrives in the webhook payload.
   */
  async findRegisteredByRepository(repositoryId: RepositoryId, client: DatabaseClient = this.db): Promise<WebhookRow | null> {
    const { rows } = await client.query<WebhookRow>(
      `SELECT id, workspace_id, repository_id, integration_id,
              external_webhook_id, delivery_url, secret_ref,
              registration_status, registration_attempts,
              last_attempt_at, retry_after,
              delivery_health, consecutive_failures,
              last_delivery_at, last_failure_at,
              created_at, updated_at
       FROM webhooks
       WHERE repository_id     = $1::uuid
         AND registration_status = 'registered'
       LIMIT 1`,
      [repositoryId],
    );
    return rows[0] ?? null;
  }

  /** List all webhooks for a workspace (for integration management UI). */
  async listForWorkspace(
    workspaceId: WorkspaceId,
    client:      DatabaseClient = this.db,
  ): Promise<WebhookRow[]> {
    const { rows } = await client.query<WebhookRow>(
      `SELECT id, workspace_id, repository_id, integration_id,
              external_webhook_id, delivery_url, secret_ref,
              registration_status, registration_attempts,
              last_attempt_at, retry_after,
              delivery_health, consecutive_failures,
              last_delivery_at, last_failure_at,
              created_at, updated_at
       FROM webhooks
       WHERE workspace_id = $1::uuid
       ORDER BY created_at ASC`,
      [workspaceId],
    );
    return rows;
  }

  /** List webhooks for a specific integration (used by deregister-all-on-disconnect). */
  async listForIntegration(
    integrationId: IntegrationId,
    client:        DatabaseClient = this.db,
  ): Promise<WebhookRow[]> {
    const { rows } = await client.query<WebhookRow>(
      `SELECT id, workspace_id, repository_id, integration_id,
              external_webhook_id, delivery_url, secret_ref,
              registration_status, registration_attempts,
              last_attempt_at, retry_after,
              delivery_health, consecutive_failures,
              last_delivery_at, last_failure_at,
              created_at, updated_at
       FROM webhooks
       WHERE integration_id = $1::uuid
         AND registration_status NOT IN ('deregistered')
       ORDER BY created_at ASC`,
      [integrationId],
    );
    return rows;
  }

  /**
   * Find webhooks due for a retry attempt.
   * Called by the registration worker to claim the next batch.
   */
  async listDueForRetry(
    now:        Date,
    batchLimit: number,
    client:     DatabaseClient = this.db,
  ): Promise<WebhookRow[]> {
    const { rows } = await client.query<WebhookRow>(
      `SELECT id, workspace_id, repository_id, integration_id,
              external_webhook_id, delivery_url, secret_ref,
              registration_status, registration_attempts,
              last_attempt_at, retry_after,
              delivery_health, consecutive_failures,
              last_delivery_at, last_failure_at,
              created_at, updated_at
       FROM webhooks
       WHERE registration_status = 'pending'
         AND (retry_after IS NULL OR retry_after <= $1::timestamptz)
       ORDER BY retry_after NULLS FIRST, created_at ASC
       LIMIT $2::integer`,
      [now, batchLimit],
    );
    return rows;
  }

  // ---------------------------------------------------------------------------
  // Status transitions (all called inside transactions with audit)
  // ---------------------------------------------------------------------------

  /**
   * Marks a webhook as 'registering' to prevent concurrent workers picking it up.
   * Returns NULL when the row no longer exists or is not in 'pending' state
   * (another worker already claimed it).
   */
  async claimForRegistration(id: WebhookId, tx: DatabaseClient): Promise<WebhookRow | null> {
    const { rows } = await tx.query<WebhookRow>(
      `UPDATE webhooks
       SET registration_status   = 'registering',
           registration_attempts = registration_attempts + 1,
           last_attempt_at       = now(),
           retry_after           = NULL,
           updated_at            = now()
       WHERE id                  = $1::uuid
         AND registration_status = 'pending'
       RETURNING id, workspace_id, repository_id, integration_id,
                 external_webhook_id, delivery_url, secret_ref,
                 registration_status, registration_attempts,
                 last_attempt_at, retry_after,
                 delivery_health, consecutive_failures,
                 last_delivery_at, last_failure_at,
                 created_at, updated_at`,
      [id],
    );
    return rows[0] ?? null;
  }

  /**
   * Records a successful registration.
   * Stores the platform-assigned hook ID and transitions to 'registered'.
   */
  async markRegistered(
    id:                 WebhookId,
    externalWebhookId:  string,
    tx:                 DatabaseClient,
  ): Promise<WebhookRow | null> {
    const { rows } = await tx.query<WebhookRow>(
      `UPDATE webhooks
       SET registration_status  = 'registered',
           external_webhook_id  = $2::text,
           delivery_health      = 'healthy',
           consecutive_failures = 0,
           last_attempt_at      = now(),
           retry_after          = NULL,
           updated_at           = now()
       WHERE id = $1::uuid
       RETURNING id, workspace_id, repository_id, integration_id,
                 external_webhook_id, delivery_url, secret_ref,
                 registration_status, registration_attempts,
                 last_attempt_at, retry_after,
                 delivery_health, consecutive_failures,
                 last_delivery_at, last_failure_at,
                 created_at, updated_at`,
      [id, externalWebhookId],
    );
    return rows[0] ?? null;
  }

  /**
   * Records a registration failure.
   * If maxAttempts is reached, status moves to 'failed'; otherwise back to 'pending'
   * with a retry_after timestamp for exponential backoff.
   *
   * Backoff schedule (PRD §2.1: 3 retries over 30 minutes):
   *   attempt 1: retry after 5 min
   *   attempt 2: retry after 10 min
   *   attempt 3: retry after 15 min
   *   attempt ≥ 4: status = 'failed'
   */
  async markRegistrationFailed(
    id:          WebhookId,
    attempts:    number,
    maxAttempts: number,
    tx:          DatabaseClient,
  ): Promise<WebhookRow | null> {
    const isFinal     = attempts >= maxAttempts;
    const nextStatus  = isFinal ? 'failed' : 'pending';
    const retryAfter  = isFinal ? null : new Date(Date.now() + this.#retryDelayMs(attempts));

    const { rows } = await tx.query<WebhookRow>(
      `UPDATE webhooks
       SET registration_status = $2::text,
           retry_after         = $3::timestamptz,
           last_attempt_at     = now(),
           updated_at          = now()
       WHERE id = $1::uuid
       RETURNING id, workspace_id, repository_id, integration_id,
                 external_webhook_id, delivery_url, secret_ref,
                 registration_status, registration_attempts,
                 last_attempt_at, retry_after,
                 delivery_health, consecutive_failures,
                 last_delivery_at, last_failure_at,
                 created_at, updated_at`,
      [id, nextStatus, retryAfter],
    );
    return rows[0] ?? null;
  }

  /**
   * Records delivery health from the webhook receiver.
   * Called on each incoming payload (success or failure).
   */
  async recordDelivery(
    id:      WebhookId,
    success: boolean,
    client:  DatabaseClient = this.db,
  ): Promise<void> {
    if (success) {
      await client.query(
        `UPDATE webhooks
         SET delivery_health      = 'healthy',
             consecutive_failures = 0,
             last_delivery_at     = now(),
             updated_at           = now()
         WHERE id = $1::uuid`,
        [id],
      );
    } else {
      await client.query(
        `UPDATE webhooks
         SET consecutive_failures = consecutive_failures + 1,
             delivery_health      = CASE
               WHEN consecutive_failures + 1 >= 10 THEN 'failed'
               WHEN consecutive_failures + 1 >= 3  THEN 'degraded'
               ELSE delivery_health
             END,
             last_failure_at  = now(),
             updated_at       = now()
         WHERE id = $1::uuid`,
        [id],
      );
    }
  }

  /**
   * Marks a webhook as deregistered (after successful platform teardown).
   * Called inside transaction with audit write.
   */
  async markDeregistered(id: WebhookId, tx: DatabaseClient): Promise<WebhookRow | null> {
    const { rows } = await tx.query<WebhookRow>(
      `UPDATE webhooks
       SET registration_status = 'deregistered',
           updated_at          = now()
       WHERE id = $1::uuid
       RETURNING id, workspace_id, repository_id, integration_id,
                 external_webhook_id, delivery_url, secret_ref,
                 registration_status, registration_attempts,
                 last_attempt_at, retry_after,
                 delivery_health, consecutive_failures,
                 last_delivery_at, last_failure_at,
                 created_at, updated_at`,
      [id],
    );
    return rows[0] ?? null;
  }

  /**
   * Resets a 'failed' or 'deregistered' webhook to 'pending' for re-registration.
   * Called when the admin re-enables monitoring on a repository.
   */
  async resetToPending(id: WebhookId, tx: DatabaseClient): Promise<WebhookRow | null> {
    const { rows } = await tx.query<WebhookRow>(
      `UPDATE webhooks
       SET registration_status   = 'pending',
           registration_attempts = 0,
           retry_after           = NULL,
           external_webhook_id   = NULL,
           updated_at            = now()
       WHERE id = $1::uuid
         AND registration_status IN ('failed', 'deregistered')
       RETURNING id, workspace_id, repository_id, integration_id,
                 external_webhook_id, delivery_url, secret_ref,
                 registration_status, registration_attempts,
                 last_attempt_at, retry_after,
                 delivery_health, consecutive_failures,
                 last_delivery_at, last_failure_at,
                 created_at, updated_at`,
      [id],
    );
    return rows[0] ?? null;
  }

  // ---------------------------------------------------------------------------
  // Failures log
  // ---------------------------------------------------------------------------

  async insertFailure(
    input: {
      workspaceId:     WorkspaceId;
      repositoryId:    RepositoryId | null;
      webhookId:       WebhookId | null;
      failureType:     'delivery' | 'registration' | 'deregistration' | 'signature_invalid';
      platformStatus:  number | null;
      errorMessage:    string;
      attemptNumber:   number;
      platformEventId: string | null;
    },
    client: DatabaseClient = this.db,
  ): Promise<void> {
    await client.query(
      `INSERT INTO webhook_failures
         (workspace_id, repository_id, webhook_id, failure_type,
          platform_status, error_message, attempt_number, platform_event_id)
       VALUES ($1::uuid,$2::uuid,$3::uuid,$4::text,$5::integer,$6::text,$7::smallint,$8::text)`,
      [
        input.workspaceId, input.repositoryId, input.webhookId,
        input.failureType, input.platformStatus, input.errorMessage,
        input.attemptNumber, input.platformEventId,
      ],
    );
  }

  async listFailuresForRepository(
    repositoryId: RepositoryId,
    pageSize:     number,
    client:       DatabaseClient = this.db,
  ): Promise<Array<{
    id:               bigint;
    failure_type:     string;
    platform_status:  number | null;
    error_message:    string;
    attempt_number:   number;
    platform_event_id: string | null;
    created_at:       Date;
  }>> {
    const { rows } = await client.query<{
      id: string; failure_type: string; platform_status: number | null;
      error_message: string; attempt_number: number;
      platform_event_id: string | null; created_at: Date;
    }>(
      `SELECT id, failure_type, platform_status, error_message,
              attempt_number, platform_event_id, created_at
       FROM webhook_failures
       WHERE repository_id = $1::uuid
       ORDER BY created_at DESC
       LIMIT LEAST($2::integer, 100)`,
      [repositoryId, pageSize],
    );
    return rows.map(r => ({ ...r, id: BigInt(r.id) }));
  }

  // ---------------------------------------------------------------------------
  // Private helpers
  // ---------------------------------------------------------------------------

  /**
   * Exponential backoff delay for registration retries.
   * PRD §2.1 specifies "3 retries over 30 minutes":
   *   attempt 1 → 5 min,  attempt 2 → 10 min,  attempt 3 → 15 min  = 30 min total
   */
  #retryDelayMs(attempt: number): number {
    const minutes = Math.min(attempt * 5, 15);
    return minutes * 60 * 1_000;
  }
}
