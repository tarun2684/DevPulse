/**
 * DataRetentionRepository — reads and writes data_retention_jobs and
 * executes row-level raw_events deletions for retention enforcement.
 */

import type { DatabaseClient } from '../../shared/db/types.js';
import type { WorkspaceId }    from '../../shared/types/branded.js';

export type RetentionJobId = string & { readonly __brand: 'RetentionJobId' };

export type RetentionRunType =
  | 'scheduled'
  | 'manual'
  | 'partition_create'
  | 'partition_drop';

export type RetentionStatus = 'running' | 'completed' | 'failed';

export interface RetentionJobRow {
  id:                  RetentionJobId;
  workspace_id:        WorkspaceId | null;
  run_type:            RetentionRunType;
  status:              RetentionStatus;
  cutoff_date:         Date | null;
  raw_events_deleted:  bigint;
  partitions_created:  number;
  partitions_dropped:  number;
  error_message:       string | null;
  started_at:          Date;
  completed_at:        Date | null;
}

export interface WorkspaceRetentionCutoff {
  workspace_id:     WorkspaceId;
  retention_months: number;
  cutoff_ts:        Date;
}

export class DataRetentionRepository {
  constructor(private readonly db: DatabaseClient) {}

  async insertJob(
    input: { workspaceId: WorkspaceId | null; runType: RetentionRunType; cutoffDate: Date | null },
    client: DatabaseClient = this.db,
  ): Promise<RetentionJobRow> {
    const { rows } = await client.query<RetentionJobRow>(
      `INSERT INTO data_retention_jobs (workspace_id, run_type, cutoff_date, status)
       VALUES ($1::uuid, $2::text, $3::timestamptz, 'running')
       RETURNING id, workspace_id, run_type, status, cutoff_date, raw_events_deleted,
                 partitions_created, partitions_dropped, error_message, started_at, completed_at`,
      [input.workspaceId, input.runType, input.cutoffDate],
    );
    const row = rows[0];
    if (!row) throw new Error('insert_retention_job returned no rows');
    return row;
  }

  async updateJobStatus(
    jobId:              RetentionJobId,
    status:             RetentionStatus,
    rawEventsDeleted:   bigint,
    partitionsCreated:  number,
    partitionsDropped:  number,
    errorMessage:       string | null,
    client:             DatabaseClient = this.db,
  ): Promise<void> {
    await client.query(
      `UPDATE data_retention_jobs
       SET status = $2::text, raw_events_deleted = $3::bigint,
           partitions_created = $4::smallint, partitions_dropped = $5::smallint,
           error_message = $6::text, completed_at = now()
       WHERE id = $1::uuid`,
      [jobId, status, rawEventsDeleted, partitionsCreated, partitionsDropped, errorMessage],
    );
  }

  async listJobsForWorkspace(
    workspaceId: WorkspaceId | null,
    includeAll:  boolean,
    pageSize:    number,
    client:      DatabaseClient = this.db,
  ): Promise<RetentionJobRow[]> {
    const { rows } = await client.query<RetentionJobRow>(
      `SELECT id, workspace_id, run_type, status, cutoff_date, raw_events_deleted,
              partitions_created, partitions_dropped, error_message, started_at, completed_at
       FROM data_retention_jobs
       WHERE ($1::uuid IS NULL OR workspace_id = $1::uuid)
         AND ($2::boolean IS TRUE OR run_type IN ('scheduled','manual'))
       ORDER BY started_at DESC
       LIMIT LEAST($3::integer, 50)`,
      [workspaceId, includeAll, pageSize],
    );
    return rows;
  }

  /** Returns retention cutoffs for all active workspaces. */
  async getWorkspaceRetentionCutoffs(client: DatabaseClient = this.db): Promise<WorkspaceRetentionCutoff[]> {
    const { rows } = await client.query<{ workspace_id: string; retention_months: number; cutoff_ts: Date }>(
      `SELECT id AS workspace_id, retention_months,
              (now() - (retention_months * INTERVAL '1 month'))::timestamptz AS cutoff_ts
       FROM workspaces
       WHERE deleted_at IS NULL
       ORDER BY retention_months ASC`,
      [],
    );
    return rows.map(r => ({
      workspace_id:     r.workspace_id as WorkspaceId,
      retention_months: r.retention_months,
      cutoff_ts:        r.cutoff_ts,
    }));
  }

  /**
   * Deletes one batch of raw events for a workspace older than cutoffTs.
   * Returns the number of rows deleted.
   * Call repeatedly until deletedCount === 0 (Rules §5.4.4 — short transactions).
   */
  async deleteRawEventsBatch(
    workspaceId: WorkspaceId,
    cutoffTs:    Date,
    batchLimit:  number,
    tx:          DatabaseClient,
  ): Promise<bigint> {
    const { rows } = await tx.query<{ deleted_count: string }>(
      `WITH deleted AS (
         DELETE FROM raw_events
         WHERE id IN (
           SELECT id FROM raw_events
           WHERE workspace_id = $1::uuid AND received_at < $2::timestamptz
           LIMIT $3::integer
         )
         RETURNING id
       )
       SELECT COUNT(*)::bigint AS deleted_count FROM deleted`,
      [workspaceId, cutoffTs, batchLimit],
    );
    return BigInt(rows[0]?.deleted_count ?? '0');
  }
}
