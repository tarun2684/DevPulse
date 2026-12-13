/**
 * backfill.repository.ts — CRUD for backfill_jobs (migration 0015).
 *
 * Rules §5.4.1: raw SQL only, no ORM.
 * Rules §4.7.1: callers write audit_log in the same TX as status transitions.
 */

import type { Pool, PoolClient } from 'pg';
import type { WorkspaceId } from '../../shared/types/branded.js';

export type BackfillStatus   = 'pending' | 'running' | 'completed' | 'failed' | 'cancelled';
export type BackfillTrigger  = 'auto' | 'manual';
export type BackfillPlatform = 'github' | 'gitlab';

export interface BackfillJobRow {
  id:                         string;
  workspace_id:               WorkspaceId;
  repository_id:              string;
  integration_id:             string;
  platform:                   BackfillPlatform;
  depth_days:                 number;
  cutoff_date:                Date;
  status:                     BackfillStatus;
  trigger_type:               BackfillTrigger;
  triggered_by:               string | null;
  commits_cursor:             Record<string, unknown> | null;
  prs_cursor:                 Record<string, unknown> | null;
  commits_done:               boolean;
  prs_done:                   boolean;
  pages_fetched:              number;
  events_fetched:             number;
  events_ingested:            number;
  events_skipped:             number;
  commits_ingested:           number;
  prs_ingested:               number;
  rate_limit_requests_used:   number;
  rate_limit_window_reset_at: Date | null;
  error_message:              string | null;
  last_error_at:              Date | null;
  retry_count:                number;
  started_at:                 Date | null;
  completed_at:               Date | null;
  last_progress_at:           Date | null;
  created_at:                 Date;
  updated_at:                 Date;
}

export interface CreateBackfillJobInput {
  workspaceId:    WorkspaceId;
  repositoryId:   string;
  integrationId:  string;
  platform:       BackfillPlatform;
  depthDays:      30 | 60 | 90;
  cutoffDate:     Date;
  triggerType:    BackfillTrigger;
  triggeredBy:    string | null;
}

export interface UpdateProgressInput {
  pagesIncrement?:         number;
  eventsIncrementFetched?: number;
  eventsIncrementIngested?: number;
  eventsIncrementSkipped?: number;
  commitsIncrementIngested?: number;
  prsIncrementIngested?:   number;
  commitsCursor?:          Record<string, unknown> | null;
  prsCursor?:              Record<string, unknown> | null;
  commitsDone?:            boolean;
  prsDone?:                boolean;
  rateLimitRequestsUsed?:  number;
  rateLimitWindowResetAt?: Date | null;
}

export class BackfillRepository {
  constructor(private readonly pool: Pool) {}

  // ---------------------------------------------------------------------------
  // Create
  // ---------------------------------------------------------------------------

  /**
   * Inserts a new backfill job in 'pending' state.
   * Will fail if a non-terminal job already exists for this repository
   * (unique partial index backfill_jobs_repo_active_uidx).
   *
   * @example
   * const job = await repo.create({ workspaceId, repositoryId, integrationId,
   *   platform: 'github', depthDays: 90, cutoffDate: cutoff,
   *   triggerType: 'auto', triggeredBy: null });
   */
  async create(input: CreateBackfillJobInput): Promise<BackfillJobRow> {
    const { rows } = await this.pool.query<BackfillJobRow>(
      `INSERT INTO backfill_jobs
         (workspace_id, repository_id, integration_id, platform,
          depth_days, cutoff_date, trigger_type, triggered_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       RETURNING *`,
      [
        input.workspaceId,
        input.repositoryId,
        input.integrationId,
        input.platform,
        input.depthDays,
        input.cutoffDate,
        input.triggerType,
        input.triggeredBy,
      ],
    );
    return rows[0]!;
  }

  // ---------------------------------------------------------------------------
  // Read
  // ---------------------------------------------------------------------------

  async findById(id: string): Promise<BackfillJobRow | null> {
    const { rows } = await this.pool.query<BackfillJobRow>(
      `SELECT * FROM backfill_jobs WHERE id = $1`,
      [id],
    );
    return rows[0] ?? null;
  }

  /** Returns the currently active (non-terminal) job for a repository, or null. */
  async findActiveByRepository(repositoryId: string): Promise<BackfillJobRow | null> {
    const { rows } = await this.pool.query<BackfillJobRow>(
      `SELECT * FROM backfill_jobs
       WHERE repository_id = $1
         AND status NOT IN ('completed', 'failed', 'cancelled')
       LIMIT 1`,
      [repositoryId],
    );
    return rows[0] ?? null;
  }

  /**
   * Lists backfill jobs for a workspace, most recent first.
   * Supports optional repositoryId filter and cursor-based pagination.
   */
  async listByWorkspace(
    workspaceId:  string,
    opts: {
      repositoryId?: string;
      status?:       BackfillStatus;
      limit?:        number;
      offset?:       number;
    } = {},
  ): Promise<BackfillJobRow[]> {
    const { repositoryId, status, limit = 25, offset = 0 } = opts;
    const conditions: string[] = ['workspace_id = $1'];
    const params: unknown[] = [workspaceId];
    let idx = 2;

    if (repositoryId) {
      conditions.push(`repository_id = $${idx++}`);
      params.push(repositoryId);
    }
    if (status) {
      conditions.push(`status = $${idx++}`);
      params.push(status);
    }

    params.push(limit, offset);
    const { rows } = await this.pool.query<BackfillJobRow>(
      `SELECT * FROM backfill_jobs
       WHERE ${conditions.join(' AND ')}
       ORDER BY created_at DESC
       LIMIT $${idx++} OFFSET $${idx}`,
      params,
    );
    return rows;
  }

  // ---------------------------------------------------------------------------
  // Status transitions
  // ---------------------------------------------------------------------------

  /** Transitions a job from pending → running. Sets started_at. */
  async markRunning(id: string, client?: PoolClient): Promise<void> {
    const db = client ?? this.pool;
    await db.query(
      `UPDATE backfill_jobs
       SET status = 'running', started_at = now(), updated_at = now()
       WHERE id = $1 AND status = 'pending'`,
      [id],
    );
  }

  /** Transitions a job to completed. Sets completed_at. */
  async markCompleted(id: string, client?: PoolClient): Promise<void> {
    const db = client ?? this.pool;
    await db.query(
      `UPDATE backfill_jobs
       SET status = 'completed', completed_at = now(), updated_at = now()
       WHERE id = $1`,
      [id],
    );
  }

  /** Marks job as failed, records error details. */
  async markFailed(
    id:           string,
    errorMessage: string,
    client?:      PoolClient,
  ): Promise<void> {
    const db = client ?? this.pool;
    await db.query(
      `UPDATE backfill_jobs
       SET status = 'failed',
           error_message  = $2,
           last_error_at  = now(),
           retry_count    = retry_count + 1,
           completed_at   = now(),
           updated_at     = now()
       WHERE id = $1`,
      [id, errorMessage],
    );
  }

  /** Marks job as cancelled (admin action). */
  async markCancelled(id: string, client?: PoolClient): Promise<void> {
    const db = client ?? this.pool;
    await db.query(
      `UPDATE backfill_jobs
       SET status = 'cancelled', completed_at = now(), updated_at = now()
       WHERE id = $1 AND status NOT IN ('completed', 'failed')`,
      [id],
    );
  }

  // ---------------------------------------------------------------------------
  // Progress updates (called after each page batch)
  // ---------------------------------------------------------------------------

  /**
   * Atomically increments progress counters and persists cursor + rate-limit state.
   * Called after each successfully-processed page so the job is resumable.
   *
   * @example
   * await repo.updateProgress(jobId, {
   *   pagesIncrement: 1,
   *   eventsIncrementFetched: 100,
   *   eventsIncrementIngested: 87,
   *   eventsIncrementSkipped: 13,
   *   commitsCursor: { sha: 'abc123', page: 5 },
   *   rateLimitRequestsUsed: 1201,
   *   rateLimitWindowResetAt: new Date('2026-06-06T11:00:00Z'),
   * });
   */
  async updateProgress(id: string, input: UpdateProgressInput): Promise<void> {
    const sets: string[] = ['updated_at = now()', 'last_progress_at = now()'];
    const params: unknown[] = [id];
    let idx = 2;

    if (input.pagesIncrement) {
      sets.push(`pages_fetched = pages_fetched + $${idx++}`);
      params.push(input.pagesIncrement);
    }
    if (input.eventsIncrementFetched) {
      sets.push(`events_fetched = events_fetched + $${idx++}`);
      params.push(input.eventsIncrementFetched);
    }
    if (input.eventsIncrementIngested) {
      sets.push(`events_ingested = events_ingested + $${idx++}`);
      params.push(input.eventsIncrementIngested);
    }
    if (input.eventsIncrementSkipped) {
      sets.push(`events_skipped = events_skipped + $${idx++}`);
      params.push(input.eventsIncrementSkipped);
    }
    if (input.commitsIncrementIngested) {
      sets.push(`commits_ingested = commits_ingested + $${idx++}`);
      params.push(input.commitsIncrementIngested);
    }
    if (input.prsIncrementIngested) {
      sets.push(`prs_ingested = prs_ingested + $${idx++}`);
      params.push(input.prsIncrementIngested);
    }
    if (input.commitsCursor !== undefined) {
      sets.push(`commits_cursor = $${idx++}`);
      params.push(input.commitsCursor ? JSON.stringify(input.commitsCursor) : null);
    }
    if (input.prsCursor !== undefined) {
      sets.push(`prs_cursor = $${idx++}`);
      params.push(input.prsCursor ? JSON.stringify(input.prsCursor) : null);
    }
    if (input.commitsDone !== undefined) {
      sets.push(`commits_done = $${idx++}`);
      params.push(input.commitsDone);
    }
    if (input.prsDone !== undefined) {
      sets.push(`prs_done = $${idx++}`);
      params.push(input.prsDone);
    }
    if (input.rateLimitRequestsUsed !== undefined) {
      sets.push(`rate_limit_requests_used = $${idx++}`);
      params.push(input.rateLimitRequestsUsed);
    }
    if (input.rateLimitWindowResetAt !== undefined) {
      sets.push(`rate_limit_window_reset_at = $${idx++}`);
      params.push(input.rateLimitWindowResetAt);
    }

    if (sets.length === 2) return; // nothing to update

    await this.pool.query(
      `UPDATE backfill_jobs SET ${sets.join(', ')} WHERE id = $1`,
      params,
    );
  }
}
