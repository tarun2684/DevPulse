/**
 * StorageStatsService — aggregates storage statistics for the admin API.
 *
 * No ConsentGuard — this returns workspace-level aggregate counts,
 * not individual developer data.
 *
 * Rules §10.3: heavy aggregates should be pre-computed where possible.
 * For raw_events counts, we use partition-level estimates (reltuples) for
 * large workspaces and exact counts only when asked.
 */

import { AppError }                      from '../../shared/errors/codes.js';
import type { WorkspaceId, UserId }      from '../../shared/types/branded.js';
import type { WorkspacesRepository }     from '../workspaces/workspaces.repository.js';
import type { RawEventsRepository }      from './raw-events.repository.js';
import type { DataRetentionRepository, RetentionJobRow }  from './data-retention.repository.js';
import type { StorageStatsResponse, RetentionJobResponse } from './storage.schemas.js';
import type { DatabaseTransaction }      from '../../shared/db/types.js';

export class StorageStatsService {
  constructor(
    private readonly workspacesRepo: WorkspacesRepository,
    private readonly rawEventsRepo:  RawEventsRepository,
    private readonly retentionRepo:  DataRetentionRepository,
    private readonly withTx:         DatabaseTransaction,
  ) {}

  // ──────────────────────────────────────────────────────────────────────────
  // Storage stats
  // ──────────────────────────────────────────────────────────────────────────

  async getStorageStats(workspaceId: WorkspaceId): Promise<StorageStatsResponse> {
    const ws = await this.workspacesRepo.findById(workspaceId);
    if (!ws || ws.deleted_at) throw new AppError('WORKSPACE_NOT_FOUND');

    const cutoffDate = new Date();
    cutoffDate.setMonth(cutoffDate.getMonth() - ws.retention_months);

    // Exact count for this workspace (partition pruned — efficient)
    const rawEventCount = await this.rawEventsRepo.countForWorkspace(workspaceId, null, null);

    // Oldest event
    const oldestEventAt = await this.rawEventsRepo.oldestEventTs(workspaceId);

    // All partitions (workspace-agnostic system view)
    const partitions = await this.rawEventsRepo.listPartitions();

    // Last retention run for this workspace
    const jobs = await this.retentionRepo.listJobsForWorkspace(workspaceId, false, 1);
    const lastJob = jobs[0] ?? null;

    return {
      workspace_id:     workspaceId as string,
      retention_months: ws.retention_months,
      cutoff_date:      cutoffDate.toISOString(),
      raw_event_count:  Number(rawEventCount),
      oldest_event_at:  oldestEventAt?.toISOString() ?? null,
      partition_count:  partitions.length,
      partitions:       partitions.map(p => ({
        partition_name:      p.partition_name,
        partition_bound:     p.partition_bound,
        size_pretty:         null,  // available in pg_catalog but not returned here for brevity
        estimated_row_count: Number(p.estimated_row_count),
      })),
      last_retention_run: lastJob ? {
        status:             lastJob.status,
        raw_events_deleted: Number(lastJob.raw_events_deleted),
        completed_at:       lastJob.completed_at?.toISOString() ?? null,
      } : null,
    };
  }

  // ──────────────────────────────────────────────────────────────────────────
  // Retention job history
  // ──────────────────────────────────────────────────────────────────────────

  async listRetentionJobs(
    workspaceId:          WorkspaceId,
    includePartitionOps:  boolean,
    pageSize:             number,
  ): Promise<{ items: RetentionJobResponse[]; nextCursor: null }> {
    const ws = await this.workspacesRepo.findById(workspaceId);
    if (!ws || ws.deleted_at) throw new AppError('WORKSPACE_NOT_FOUND');

    const rows = await this.retentionRepo.listJobsForWorkspace(
      workspaceId, includePartitionOps, pageSize,
    );

    return {
      items:      rows.map(r => this.#toJobResponse(r)),
      nextCursor: null, // simple list for now — can add cursor if needed
    };
  }

  // ──────────────────────────────────────────────────────────────────────────
  // Manual trigger
  // ──────────────────────────────────────────────────────────────────────────

  /**
   * Enqueues an immediate retention enforcement run for a single workspace.
   * The actual work is done by the BullMQ worker; this just creates the job
   * record and returns the job ID for tracking.
   *
   * In production this would add a job to the 'maintenance' BullMQ queue.
   * For now it returns the job record; Phase 17 (launch prep) wires the queue.
   */
  async triggerRetention(workspaceId: WorkspaceId, actorUserId: UserId): Promise<{ jobId: string }> {
    const ws = await this.workspacesRepo.findById(workspaceId);
    if (!ws || ws.deleted_at) throw new AppError('WORKSPACE_NOT_FOUND');

    const cutoffDate = new Date();
    cutoffDate.setMonth(cutoffDate.getMonth() - ws.retention_months);

    // Check if there's already a running job for this workspace
    const recent = await this.retentionRepo.listJobsForWorkspace(workspaceId, false, 1);
    if (recent[0]?.status === 'running') {
      throw new AppError('RETENTION_JOB_RUNNING');
    }

    const job = await this.retentionRepo.insertJob({
      workspaceId,
      runType:    'manual',
      cutoffDate,
    });

    // TODO(Phase 17): maintenanceQueue.add('maintenance.enforce_retention', { workspaceId }, { priority: 5 })

    return { jobId: job.id as string };
  }

  // ──────────────────────────────────────────────────────────────────────────
  // Private helpers
  // ──────────────────────────────────────────────────────────────────────────

  #toJobResponse(row: RetentionJobRow): RetentionJobResponse {
    return {
      id:                  row.id as string,
      workspace_id:        row.workspace_id as string | null,
      run_type:            row.run_type,
      status:              row.status,
      cutoff_date:         row.cutoff_date?.toISOString() ?? null,
      raw_events_deleted:  Number(row.raw_events_deleted),
      partitions_created:  row.partitions_created,
      partitions_dropped:  row.partitions_dropped,
      error_message:       row.error_message,
      started_at:          row.started_at.toISOString(),
      completed_at:        row.completed_at?.toISOString() ?? null,
    };
  }
}
