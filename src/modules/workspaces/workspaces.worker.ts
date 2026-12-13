/**
 * workspaces.worker.ts — BullMQ worker for workspace hard-delete maintenance.
 *
 * Job: workspaces.hard_delete
 * Schedule: daily at 04:00 UTC
 * Purpose: permanently delete workspaces that have passed their grace window
 *          (status='pending_delete' AND delete_at <= now()).
 *
 * ON DELETE CASCADE on all child FK relationships propagates automatically
 * (see hard_delete_workspace.sql).  audit_log rows survive via ON DELETE SET NULL.
 *
 * Rules §5.4.3 — no I/O inside DB transactions.
 * Rules §4.7.1 — no audit entry for the hard-delete itself; the pending_delete
 *               transition was already audited by the delete() service method.
 */

import { Worker, Queue, type Job }     from 'bullmq';
import type { WorkspacesRepository }   from './workspaces.repository.js';

export const WORKSPACES_QUEUE_NAME      = 'workspaces';
export const HARD_DELETE_JOB_NAME       = 'workspaces.hard_delete';

const BATCH_SIZE = 50;

// ── Processor ──────────────────────────────────────────────────────────────────

export function makeHardDeleteProcessor(
  workspacesRepo: WorkspacesRepository,
) {
  return async function hardDeleteProcessor(job: Job): Promise<{ deleted: number }> {
    let totalDeleted = 0;

    // Batch-process workspaces past their delete_at timestamp
    while (true) {
      const batch = await workspacesRepo.listPastDeleteAt(BATCH_SIZE);
      if (batch.length === 0) break;

      for (const row of batch) {
        const deleted = await workspacesRepo.hardDelete(row.id);
        if (deleted) totalDeleted += 1;
      }

      await job.updateProgress(totalDeleted);

      if (batch.length < BATCH_SIZE) break;
    }

    return { deleted: totalDeleted };
  };
}

// ── Job registration ────────────────────────────────────────────────────────────

/**
 * Registers the repeatable hard-delete job in the workspaces queue.
 * Idempotent — the deterministic jobId prevents duplicate schedule entries
 * on deploy restart.
 */
export async function registerHardDeleteJob(queue: Queue): Promise<void> {
  await queue.add(
    HARD_DELETE_JOB_NAME,
    {},
    {
      repeat:       { pattern: '0 4 * * *', tz: 'UTC' },
      jobId:        `${HARD_DELETE_JOB_NAME}.cron`,
      removeOnComplete: 50,
      removeOnFail:     100,
    },
  );
}

// ── Worker options ──────────────────────────────────────────────────────────────

export const WORKSPACES_WORKER_OPTIONS = {
  concurrency:  1,
  lockDuration: 120_000, // 2 min — each hard-delete is a fast DELETE by PK
} as const;
