/**
 * snapshots.worker.ts — BullMQ cleanup worker for Module 13.4 Shareable Snapshots.
 *
 * Job: snapshots.cleanup
 *   Queue:     snapshots
 *   Schedule:  daily repeatable
 *   Action:    hard-delete shareable_snapshots rows where:
 *                expires_at  < now() - 30 days
 *              OR revoked_at < now() - 30 days
 *              (30-day grace window after expiry/revocation before hard delete)
 *   Batch:     up to 500 rows per run (SQL LIMIT)
 *
 * The 30-day grace window gives the workspace a window to observe view history
 * before the row is purged.  The rendered_payload JSONB may be large, so cleanup
 * is important to prevent table bloat.
 *
 * Rules §12.3: handlers are idempotent — rerunning on same data produces no
 * extra side effects.
 */

import type { Job }                  from 'bullmq';
import type { SnapshotsRepository }  from './snapshots.repository.js';

export interface SnapshotCleanupJobData {
  // No parameters needed — cleanup is workspace-global.
}

export interface SnapshotsWorkerDeps {
  snapshotsRepo: SnapshotsRepository;
  logger: {
    info:  (m: string, ctx?: object) => void;
    warn:  (m: string, ctx?: object) => void;
    error: (m: string, ctx?: object) => void;
  };
}

/**
 * Daily cleanup: hard-delete snapshot rows past the 30-day grace window.
 *
 * Continues on individual row errors to avoid a single bad row blocking the batch.
 */
export async function handleSnapshotCleanup(
  job:  Job<SnapshotCleanupJobData>,
  deps: SnapshotsWorkerDeps,
): Promise<void> {
  deps.logger.info('snapshots.cleanup.start', { jobId: job.id });

  const rows = await deps.snapshotsRepo.findExpiredForCleanup();
  deps.logger.info('snapshots.cleanup.found', { count: rows.length });

  let deleted = 0;
  let failed  = 0;

  for (const row of rows) {
    try {
      await deps.snapshotsRepo.deleteByIdInternal(row.id);
      deleted++;
    } catch (err) {
      failed++;
      deps.logger.warn('snapshots.cleanup.row_failed', {
        snapshotId: row.id,
        error: String(err),
      });
    }
  }

  deps.logger.info('snapshots.cleanup.done', { deleted, failed });
}
