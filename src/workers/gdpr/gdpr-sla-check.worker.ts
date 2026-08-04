/**
 * gdpr-sla-check.worker.ts — BullMQ worker for GDPR SLA monitoring.
 *
 * Queue:    gdpr
 * Job name: gdpr.sla_check
 * Schedule: daily (registered at app startup via BullMQ repeatable job)
 *
 * What it does:
 *   1. Finds all gdpr_requests rows with status IN ('received', 'running')
 *      AND sla_deadline < now() + 5 days.
 *   2. Flags them as approaching-SLA or breached-SLA in a notification.
 *   3. Breached SLA (deadline < now()) is a compliance incident — triggers
 *      an on-call page via the critical notification channel.
 *
 * Note: actual execution is handled by the gdpr.export and gdpr.deletion workers.
 * This worker is ONLY a watchdog that alerts when the SLA window is close or missed.
 *
 * Rules:
 *   §12.3  — Idempotent (running twice on the same day is safe — no state written).
 *   §5.4.3 — No DB transactions (read-only queries here).
 */

import { Worker, type Job }          from 'bullmq';
import type { DatabaseClient }       from '../../shared/db/types.js';
import type { GdprRepository }       from '../../modules/gdpr/gdpr.repository.js';
import type { NotificationEnqueuer } from '../../modules/notifications/enqueuer.js';

/** Warn when deadline is within this many days. */
const WARN_DAYS = 5;

export function createGdprSlaCheckWorker(
  db:         DatabaseClient,
  gdprRepo:   GdprRepository,
  notifier:   NotificationEnqueuer,
  connection: import('ioredis').RedisOptions,
): Worker {
  return new Worker(
    'gdpr',
    async (_job: Job) => {
      await runSlaCheck(db, gdprRepo, notifier);
    },
    {
      connection,
      concurrency: 1,
    },
  );
}

async function runSlaCheck(
  db:       DatabaseClient,
  gdprRepo: GdprRepository,
  notifier: NotificationEnqueuer,
): Promise<void> {
  const now         = new Date();
  const approaching = await gdprRepo.findApproachingSla(WARN_DAYS, db);

  for (const req of approaching) {
    const isBreached = req.sla_deadline <= now;

    await notifier.enqueue({
      type:     isBreached ? 'gdpr_sla_breached' : 'gdpr_sla_warning',
      userId:   req.user_id as unknown as import('../../shared/types/branded.js').UserId,
      metadata: {
        request_id:   req.id,
        kind:         req.kind,
        sla_deadline: req.sla_deadline.toISOString(),
        breached:     isBreached,
        days_remaining: Math.ceil(
          (req.sla_deadline.getTime() - now.getTime()) / (24 * 60 * 60 * 1_000),
        ),
      },
    });
  }
}
