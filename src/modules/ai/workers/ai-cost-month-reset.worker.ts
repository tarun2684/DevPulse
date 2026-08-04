/**
 * ai-cost-month-reset.worker.ts — BullMQ worker: ai.cost_month_reset
 *
 * Resets current_month_cost_cents = 0 for all workspaces on the 1st of each
 * month (in each workspace's local timezone). Runs as a repeatable job.
 *
 * Job name:   ai.cost_month_reset
 * Trigger:    Enqueued once per workspace per monthly cycle. Scheduling uses
 *             luxon for timezone-aware 1st-of-month computation (Rules §12.9).
 * Idempotent: Yes — SQL guard (last_cost_reset_at < monthStart) prevents
 *             double-firing across container restarts or DLQ replays.
 *
 * Payload: { workspaceId: string; timezone: string }
 *
 * Rules:
 * §12.1  BullMQ only.
 * §12.2  Job name: ai.cost_month_reset.
 * §12.3  Idempotent — SQL guard prevents double reset.
 * §12.5  Propagates correlationId; logs start/end/outcome.
 * §12.9  MUST NOT hardcode UTC offsets — uses luxon + workspace timezone.
 *
 * The repeatable job is scheduled by the workspace settings service on
 * workspace creation, or re-enqueued on timezone change. Schedule string
 * is NOT hardcoded UTC — the job is enqueued with a delay computed
 * from the workspace timezone's next 1st-of-month midnight.
 */

import { Worker, type Job } from 'bullmq';
import { DateTime }          from 'luxon';
import type { Redis }         from 'ioredis';
import type { AiSettingsAdminService } from '../ai-settings-admin.service.js';
import type { WorkspaceId }            from '../../../shared/types/branded.js';

export const JOB_NAME = 'ai.cost_month_reset';

export interface AiCostMonthResetPayload {
  workspaceId: string;
  /** IANA timezone string, e.g. 'America/New_York'. */
  timezone:    string;
}

// ── Worker factory ────────────────────────────────────────────────────────────

export function createAiCostMonthResetWorker(
  redis:   Redis,
  service: AiSettingsAdminService,
  logger:  { info: (m: object) => void; warn: (m: object) => void; error: (m: object) => void },
): Worker<AiCostMonthResetPayload> {
  const worker = new Worker<AiCostMonthResetPayload>(
    JOB_NAME,
    async (job: Job<AiCostMonthResetPayload>) => {
      const { workspaceId, timezone } = job.data;
      const cid = (job.opts.jobId ?? job.id ?? 'unknown') as string;

      logger.info({ correlationId: cid, workspaceId, timezone, msg: 'ai.cost_month_reset: start' });

      // Compute the start of the current month in workspace timezone
      // (Rules §12.9 — never hardcode UTC offsets).
      const now        = DateTime.now().setZone(timezone);
      const monthStart = now.startOf('month').toJSDate();

      const reset = await service.resetMonthlyCost(
        workspaceId as WorkspaceId,
        monthStart,
      );

      if (reset) {
        logger.info({
          correlationId: cid,
          workspaceId,
          timezone,
          monthStart:    monthStart.toISOString(),
          msg:           'ai.cost_month_reset: cost counter reset',
        });
      } else {
        // Guard blocked the reset — already fired this month (idempotent no-op).
        logger.warn({
          correlationId: cid,
          workspaceId,
          timezone,
          monthStart:    monthStart.toISOString(),
          msg:           'ai.cost_month_reset: guard blocked, already reset this month',
        });
      }
    },
    {
      connection: redis,
      concurrency: 10,
    },
  );

  worker.on('failed', (job, err) => {
    logger.error({
      jobId:       job?.id,
      workspaceId: job?.data?.workspaceId,
      msg:         'ai.cost_month_reset: failed',
      error:       (err as Error).message,
    });
  });

  return worker;
}

/**
 * Computes the delay in milliseconds until the start of next month in the
 * given timezone. Used to schedule the repeatable job correctly at first boot
 * or after a timezone change.
 *
 * @example
 * const delayMs = msUntilNextMonthStart('America/New_York');
 * await queue.add(JOB_NAME, { workspaceId, timezone }, { delay: delayMs });
 */
export function msUntilNextMonthStart(timezone: string): number {
  const now       = DateTime.now().setZone(timezone);
  const nextMonth = now.plus({ months: 1 }).startOf('month');
  return Math.max(0, nextMonth.toMillis() - now.toMillis());
}
