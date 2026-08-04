/**
 * sync-status.repository.ts — CRUD for sync_errors and workspace_polling_config.
 *
 * Also provides the read helpers that the sync health evaluator uses to
 * compute/update the `repositories.health` column.
 *
 * Rules §5.4.1: raw SQL only, no ORM.
 * Rules §5.7:   no PII or secrets in error_messages.
 */

import type { Pool, PoolClient } from 'pg';

// ---------------------------------------------------------------------------
// Sync error types
// ---------------------------------------------------------------------------

export type SyncErrorType =
  | 'poll_failed'
  | 'api_rate_limited'
  | 'api_auth_failed'
  | 'api_unavailable'
  | 'resync_failed'
  | 'normalization_error';

export interface SyncErrorRow {
  id:             bigint;
  workspace_id:   string;
  repository_id:  string | null;
  error_type:     SyncErrorType;
  event_type:     string | null;
  failure_reason: string;
  retry_count:    number;
  platform_status: number | null;
  correlation_id: string | null;
  created_at:     Date;
}

export interface InsertSyncErrorInput {
  workspaceId:    string;
  repositoryId?:  string | null;
  errorType:      SyncErrorType;
  eventType?:     string | null;
  failureReason:  string;
  retryCount?:    number;
  platformStatus?: number | null;
  correlationId?: string | null;
}

export interface ListSyncErrorsOptions {
  repositoryId?: string;
  errorType?:    SyncErrorType;
  limit?:        number;
  offset?:       number;
}

// ---------------------------------------------------------------------------
// Polling config types
// ---------------------------------------------------------------------------

export interface PollingConfigRow {
  workspace_id:           string;
  interval_minutes:       number;
  enabled:                boolean;
  bullmq_job_key:         string | null;
  last_polled_at:         Date | null;
  last_data_received_at:  Date | null;
  created_at:             Date;
  updated_at:             Date;
}

// ---------------------------------------------------------------------------
// Repository health snapshot (JOIN of repositories + webhooks)
// ---------------------------------------------------------------------------

export interface RepoSyncStatusRow {
  repository_id:      string;
  workspace_id:       string;
  name:               string;
  platform:           string;
  health:             'healthy' | 'degraded' | 'failed';
  last_sync_at:       Date | null;
  /** Derived from webhooks.delivery_health for the repo's active webhook */
  webhook_health:     'healthy' | 'degraded' | 'failed' | null;
  /** Number of consecutive webhook failures */
  webhook_failures:   number;
  last_delivery_at:   Date | null;
}

export class SyncStatusRepository {
  constructor(private readonly pool: Pool) {}

  // ---------------------------------------------------------------------------
  // Sync errors
  // ---------------------------------------------------------------------------

  /**
   * Appends a sync error record.
   *
   * @example
   * await repo.insertSyncError({
   *   workspaceId: 'ws-uuid',
   *   repositoryId: 'repo-uuid',
   *   errorType: 'poll_failed',
   *   failureReason: 'GitHub API returned 503',
   *   platformStatus: 503,
   *   correlationId: 'corr-id',
   * });
   */
  async insertSyncError(input: InsertSyncErrorInput): Promise<void> {
    await this.pool.query(
      `INSERT INTO sync_errors
         (workspace_id, repository_id, error_type, event_type, failure_reason,
          retry_count, platform_status, correlation_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [
        input.workspaceId,
        input.repositoryId ?? null,
        input.errorType,
        input.eventType ?? null,
        input.failureReason,
        input.retryCount ?? 0,
        input.platformStatus ?? null,
        input.correlationId ?? null,
      ],
    );
  }

  /**
   * Lists sync errors for a workspace, most recent first.
   * Filterable by repositoryId and errorType.
   *
   * @example
   * const errors = await repo.listSyncErrors('ws-uuid', {
   *   repositoryId: 'repo-uuid',
   *   limit: 50,
   * });
   */
  async listSyncErrors(workspaceId: string, opts: ListSyncErrorsOptions = {}): Promise<SyncErrorRow[]> {
    const { repositoryId, errorType, limit = 50, offset = 0 } = opts;
    const conditions: string[] = ['workspace_id = $1'];
    const params: unknown[] = [workspaceId];
    let idx = 2;

    if (repositoryId) {
      conditions.push(`repository_id = $${idx++}`);
      params.push(repositoryId);
    }
    if (errorType) {
      conditions.push(`error_type = $${idx++}`);
      params.push(errorType);
    }

    params.push(limit, offset);
    const { rows } = await this.pool.query<SyncErrorRow>(
      `SELECT id::bigint, workspace_id, repository_id, error_type, event_type,
              failure_reason, retry_count, platform_status, correlation_id, created_at
       FROM sync_errors
       WHERE ${conditions.join(' AND ')}
       ORDER BY created_at DESC
       LIMIT $${idx++} OFFSET $${idx}`,
      params,
    );
    return rows;
  }

  /** Counts sync errors by type for a workspace in a time window. */
  async countSyncErrorsByType(
    workspaceId:  string,
    sinceMinutes: number,
  ): Promise<Record<SyncErrorType, number>> {
    const { rows } = await this.pool.query<{ error_type: SyncErrorType; count: string }>(
      `SELECT error_type, COUNT(*)::text AS count
       FROM sync_errors
       WHERE workspace_id = $1
         AND created_at >= now() - ($2 * interval '1 minute')
       GROUP BY error_type`,
      [workspaceId, sinceMinutes],
    );
    const result: Record<string, number> = {};
    for (const row of rows) {
      result[row.error_type] = parseInt(row.count, 10);
    }
    return result as Record<SyncErrorType, number>;
  }

  // ---------------------------------------------------------------------------
  // Polling config
  // ---------------------------------------------------------------------------

  /**
   * Upserts the polling config for a workspace.
   * Creates the row on first call; updates on subsequent calls.
   *
   * @example
   * await repo.upsertPollingConfig('ws-uuid', { intervalMinutes: 30 });
   */
  async upsertPollingConfig(
    workspaceId: string,
    update: Partial<{
      intervalMinutes:      number;
      enabled:              boolean;
      bullmqJobKey:         string | null;
      lastPolledAt:         Date | null;
      lastDataReceivedAt:   Date | null;
    }>,
  ): Promise<PollingConfigRow> {
    const sets: string[] = ['updated_at = now()'];
    const params: unknown[] = [workspaceId];
    let idx = 2;

    if (update.intervalMinutes !== undefined) {
      sets.push(`interval_minutes = $${idx++}`);
      params.push(update.intervalMinutes);
    }
    if (update.enabled !== undefined) {
      sets.push(`enabled = $${idx++}`);
      params.push(update.enabled);
    }
    if (update.bullmqJobKey !== undefined) {
      sets.push(`bullmq_job_key = $${idx++}`);
      params.push(update.bullmqJobKey);
    }
    if (update.lastPolledAt !== undefined) {
      sets.push(`last_polled_at = $${idx++}`);
      params.push(update.lastPolledAt);
    }
    if (update.lastDataReceivedAt !== undefined) {
      sets.push(`last_data_received_at = $${idx++}`);
      params.push(update.lastDataReceivedAt);
    }

    const { rows } = await this.pool.query<PollingConfigRow>(
      `INSERT INTO workspace_polling_config (workspace_id)
       VALUES ($1)
       ON CONFLICT (workspace_id) DO UPDATE
         SET ${sets.join(', ')}
       RETURNING *`,
      params,
    );
    return rows[0]!;
  }

  async getPollingConfig(workspaceId: string): Promise<PollingConfigRow | null> {
    const { rows } = await this.pool.query<PollingConfigRow>(
      `SELECT * FROM workspace_polling_config WHERE workspace_id = $1`,
      [workspaceId],
    );
    return rows[0] ?? null;
  }

  /** Returns all workspaces with polling enabled (for the scheduler on startup). */
  async listEnabledPollingWorkspaces(): Promise<PollingConfigRow[]> {
    const { rows } = await this.pool.query<PollingConfigRow>(
      `SELECT * FROM workspace_polling_config WHERE enabled = TRUE`,
    );
    return rows;
  }

  // ---------------------------------------------------------------------------
  // Repository sync status (health + last_sync)
  // ---------------------------------------------------------------------------

  /**
   * Returns the sync status snapshot for a single repository, including
   * the active webhook's delivery health (JOINed from webhooks table).
   *
   * @example
   * const status = await repo.getRepoSyncStatus('repo-uuid', 'ws-uuid');
   */
  async getRepoSyncStatus(repositoryId: string, workspaceId: string): Promise<RepoSyncStatusRow | null> {
    const { rows } = await this.pool.query<RepoSyncStatusRow>(
      `SELECT
         r.id             AS repository_id,
         r.workspace_id,
         r.name,
         r.platform,
         r.health,
         r.last_sync_at,
         w.delivery_health AS webhook_health,
         w.consecutive_failures AS webhook_failures,
         w.last_delivery_at
       FROM repositories r
       LEFT JOIN webhooks w
         ON w.repository_id = r.id
         AND w.registration_status = 'registered'
       WHERE r.id = $1 AND r.workspace_id = $2`,
      [repositoryId, workspaceId],
    );
    return rows[0] ?? null;
  }

  /**
   * Lists sync status for all monitored repositories in a workspace.
   * Used by the health evaluator to batch-update health states.
   */
  async listMonitoredRepoSyncStatus(workspaceId: string): Promise<RepoSyncStatusRow[]> {
    const { rows } = await this.pool.query<RepoSyncStatusRow>(
      `SELECT
         r.id             AS repository_id,
         r.workspace_id,
         r.name,
         r.platform,
         r.health,
         r.last_sync_at,
         w.delivery_health AS webhook_health,
         w.consecutive_failures AS webhook_failures,
         w.last_delivery_at
       FROM repositories r
       LEFT JOIN webhooks w
         ON w.repository_id = r.id
         AND w.registration_status = 'registered'
       WHERE r.workspace_id = $1 AND r.monitored = TRUE`,
      [workspaceId],
    );
    return rows;
  }

  /**
   * Updates repositories.health and last_sync_at for a single repo.
   * Called after each poll cycle or webhook health evaluation.
   */
  async updateRepoHealth(
    repositoryId: string,
    health:       'healthy' | 'degraded' | 'failed',
    lastSyncAt?:  Date,
    client?:      PoolClient,
  ): Promise<void> {
    const db = client ?? this.pool;
    await db.query(
      `UPDATE repositories
       SET health       = $2,
           last_sync_at = COALESCE($3, last_sync_at),
           updated_at   = now()
       WHERE id = $1`,
      [repositoryId, health, lastSyncAt ?? null],
    );
  }
}
