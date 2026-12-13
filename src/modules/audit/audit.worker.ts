/**
 * audit.worker.ts — BullMQ retention worker for Module 11.8 Audit Log.
 *
 * Job: audit_log.retention
 *   Schedule: monthly (1st of each month, 03:00 UTC)
 *   Purpose:  Deletes audit_log rows ONLY for workspaces that have been
 *             hard-deleted (deleted_at IS NOT NULL) for MORE than 12 months.
 *
 * Rules (hard constraints):
 *   PRD §11.8 + Backend Rules §13.8:
 *     Audit log has a MINIMUM 12-month retention.  Normal workspace
 *     retention_months settings do NOT apply here — this worker is the
 *     only code path allowed to delete audit_log rows.
 *   §12.3 — handler is idempotent: replaying the job deletes the same set.
 *   §12.4 — batched to stay within the 10-minute timeout for large datasets.
 *   §12.5 — correlation IDs propagated; start/end/outcome logged.
 *   §12.7 — 3 retries, exponential backoff; exhausted jobs land in DLQ.
 *   §12.9 — schedule expressed as cron (UTC), not a hardcoded UTC offset.
 *
 * The job is registered as a REPEATABLE job so it survives container
 * restarts and is automatically deduped on deploy (§12.8).
 */

import type { Job, Queue, WorkerOptions } from 'bullmq';
import type { DatabaseClient }            from '../../shared/db/types.js';
import { AuditReadRepository }             from './audit-read.repository.js';
import { logger }                          from '../../shared/logger.js';

// ── Job name and queue name constants ─────────────────────────────────────────

/** Queue shared with all background maintenance jobs. */
export const AUDIT_QUEUE_NAME = 'audit';

/** Job name follows §12.2 convention: <module>.<action>. */
export const AUDIT_RETENTION_JOB_NAME = 'audit_log.retention';

/** Maximum rows deleted per batch to keep each iteration under 1 second (§5.4.4). */
const BATCH_SIZE = 5_000;

// ── Worker factory ────────────────────────────────────────────────────────────

/**
 * Returns the BullMQ processor function for the audit_log.retention job.
 * Passed to `new Worker(AUDIT_QUEUE_NAME, processor, options)` at app startup.
 *
 * @example
 * import { Worker } from 'bullmq';
 * const processor = makeAuditRetentionProcessor(db);
 * const worker = new Worker(AUDIT_QUEUE_NAME, processor, { ...AUDIT_WORKER_OPTIONS, connection });
 */
export function makeAuditRetentionProcessor(db: DatabaseClient) {
  return async function auditRetentionProcessor(job: Job): Promise<void> {
    const correlationId = (job.data as { correlationId?: string }).correlationId
      ?? `retention-${job.id}`;

    const log = logger.child({
      correlationId,
      jobName:  job.name,
      jobId:    job.id,
      queue:    AUDIT_QUEUE_NAME,
    });

    log.info({ msg: 'audit_log.retention started' });

    const repo = new AuditReadRepository(db);
    let totalDeleted = 0;

    // Batched delete loop — runs until no more eligible rows remain.
    // Each iteration stays well within 1-second transaction budget (§5.4.4).
    // eslint-disable-next-line no-constant-condition
    while (true) {
      const deleted = await repo.deleteRetentionBatch(BATCH_SIZE);
      totalDeleted += deleted;

      if (deleted < BATCH_SIZE) {
        // Fewer rows than batch size means we've exhausted eligible rows.
        break;
      }

      // Update BullMQ progress so the dashboard shows live progress.
      await job.updateProgress(totalDeleted);
    }

    log.info({ msg: 'audit_log.retention complete', totalDeleted });
  };
}

// ── Job options ───────────────────────────────────────────────────────────────

/** BullMQ job options for audit_log.retention. */
export const AUDIT_RETENTION_JOB_OPTIONS = {
  attempts:    3,
  backoff:     { type: 'exponential' as const, delay: 60_000 },
  removeOnComplete: { age: 60 * 60 * 24 * 7 },  // keep 7 days
  removeOnFail:     { age: 60 * 60 * 24 * 30 },  // keep 30 days for DLQ review
} as const;

// ── Repeatable job registration ───────────────────────────────────────────────

/**
 * Registers the audit_log.retention repeatable job on the queue.
 * Safe to call on every deploy — BullMQ deduplicates on the job name + pattern.
 *
 * Schedule: 03:00 UTC on the 1st of every month.
 *
 * @example
 * import { Queue } from 'bullmq';
 * const queue = new Queue(AUDIT_QUEUE_NAME, { connection: redisConnection });
 * await registerAuditRetentionJob(queue);
 */
export async function registerAuditRetentionJob(queue: Queue): Promise<void> {
  await queue.add(
    AUDIT_RETENTION_JOB_NAME,
    { correlationId: 'scheduled' },
    {
      ...AUDIT_RETENTION_JOB_OPTIONS,
      repeat: {
        // Runs at 03:00 UTC on the 1st of every month.
        // §12.9 — no hardcoded UTC offset; expressed as cron UTC.
        pattern: '0 3 1 * *',
        utc:     true,
      },
      jobId: `${AUDIT_RETENTION_JOB_NAME}:monthly`,  // deterministic ID for dedup
    },
  );
}

// ── Worker options ────────────────────────────────────────────────────────────

/**
 * BullMQ WorkerOptions for the audit queue worker.
 * Retention jobs can run long (large datasets) — allow up to 10 minutes (§12.4).
 */
export const AUDIT_WORKER_OPTIONS: Omit<WorkerOptions, 'connection'> = {
  concurrency: 1,          // serialized — no concurrent retention deletes
  lockDuration: 600_000,   // 10 minutes
};
