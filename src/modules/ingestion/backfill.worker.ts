/**
 * backfill.worker.ts
 *
 * BullMQ job: ingestion.backfill
 * Queue:      ingestion
 *
 * Thin BullMQ handler that delegates to BackfillService.runBackfill().
 * Handles stale-lock detection: if a job has status='running' and
 * last_progress_at is >10 min stale, re-acquire it so a crashed worker
 * doesn't permanently orphan the job.
 *
 * Rules §12.2  Job name: ingestion.backfill
 * Rules §12.3  Idempotent — each page batch is atomic + cursor-resumed
 * Rules §12.5  Logs start/end/outcome with jobId and correlationId
 * Rules §12.7  3 retries with exponential backoff
 */

import type { Job }             from 'bullmq';
import type { BackfillService } from './backfill.service.js';

// ---------------------------------------------------------------------------
// Job data
// ---------------------------------------------------------------------------

export interface BackfillJobData {
  /** UUID of the backfill_jobs row. */
  jobId:           string;
  workspaceId:     string;
  correlationId?:  string;
}

// ---------------------------------------------------------------------------
// BullMQ job config
// ---------------------------------------------------------------------------

export function getBackfillJobConfig() {
  return {
    attempts: 3,
    backoff: {
      type:  'exponential',
      delay: 30_000,   // 30 s initial; doubles each retry
    },
    removeOnComplete: { count: 500 },
    removeOnFail:     { count: 200 },
  };
}

// ---------------------------------------------------------------------------
// Worker factory
// ---------------------------------------------------------------------------

/**
 * Creates the BullMQ job handler for ingestion.backfill jobs.
 *
 * @example
 * const worker = new Worker('ingestion', createBackfillHandler(backfillService), {
 *   connection: redis,
 *   concurrency: 3,
 * });
 * worker.on('failed', (job, err) => logger.error('backfill_worker_failed', { jobId: job?.id, err }));
 */
export function createBackfillHandler(service: BackfillService) {
  return async (job: Job<BackfillJobData>): Promise<void> => {
    const { jobId, correlationId } = job.data;
    const logMeta = { jobId, correlationId, attempt: job.attemptsMade + 1 };

    console.info(JSON.stringify({ level: 'info', event: 'backfill_start', ...logMeta }));

    const startMs = Date.now();

    await service.runBackfill(jobId);

    console.info(JSON.stringify({
      level:    'info',
      event:    'backfill_complete',
      durationMs: Date.now() - startMs,
      ...logMeta,
    }));
  };
}
