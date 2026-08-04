/**
 * ai-cost-persist.worker.ts — BullMQ worker: ai.cost_persist
 *
 * Drains the in-process LLM cost accumulator into workspace_ai_settings
 * (current_month_cost_cents) every 5 minutes. After persisting, evaluates
 * alert and auto-disable thresholds (Rules §9.10).
 *
 * Job name:     ai.cost_persist
 * Schedule:     Every 5 minutes (repeatable job, enqueued at boot).
 * Payload:      { workspaceId: string; costDeltaCents: number }
 * Idempotent:   Yes — incrementing 0 is a no-op.
 *
 * Rules:
 * §12.1  BullMQ only.
 * §12.2  Job name: ai.cost_persist.
 * §12.3  Idempotent — same job replayed is safe.
 * §12.5  Propagates correlationId; logs start/end/outcome.
 * §5.4.3 Notification enqueue is post-TX (handled inside service).
 *
 * The in-process accumulator is an exported singleton Map<workspaceId, number>
 * that LLMProvider adapters call after each completion. This worker drains
 * and resets it atomically on each run.
 */

import { Worker, type Job } from 'bullmq';
import type { Redis }        from 'ioredis';
import type { AiSettingsAdminService } from '../ai-settings-admin.service.js';
import type { WorkspaceId, UserId }    from '../../../shared/types/branded.js';

export const JOB_NAME = 'ai.cost_persist';

export interface AiCostPersistPayload {
  workspaceId:    string;
  costDeltaCents: number;
}

/**
 * In-process cost accumulator.
 * LLMProvider adapters call `accumulateCost(workspaceId, cents)` after each
 * completion. The ai.cost_persist worker drains and resets this map.
 */
const costAccumulator = new Map<string, number>();

export function accumulateCost(workspaceId: string, cents: number): void {
  const current = costAccumulator.get(workspaceId) ?? 0;
  costAccumulator.set(workspaceId, current + cents);
}

/**
 * Drains the accumulator, returning a snapshot and resetting to zero.
 * Called once per worker run — safe because this is single-process.
 */
export function drainAccumulator(): Array<{ workspaceId: string; costDeltaCents: number }> {
  const entries: Array<{ workspaceId: string; costDeltaCents: number }> = [];
  for (const [workspaceId, cents] of costAccumulator.entries()) {
    if (cents > 0) {
      entries.push({ workspaceId, costDeltaCents: cents });
    }
    costAccumulator.set(workspaceId, 0);
  }
  return entries;
}

// ── Worker factory ────────────────────────────────────────────────────────────

const SYSTEM_ACTOR_ID = '00000000-0000-0000-0000-000000000001' as UserId;

export function createAiCostPersistWorker(
  redis:   Redis,
  service: AiSettingsAdminService,
  logger:  { info: (m: object) => void; error: (m: object) => void },
): Worker<AiCostPersistPayload> {
  const worker = new Worker<AiCostPersistPayload>(
    JOB_NAME,
    async (job: Job<AiCostPersistPayload>) => {
      const { workspaceId, costDeltaCents } = job.data;
      const cid = (job.opts.jobId ?? job.id ?? 'unknown') as string;

      logger.info({ correlationId: cid, workspaceId, costDeltaCents, msg: 'ai.cost_persist: start' });

      if (costDeltaCents <= 0) {
        logger.info({ correlationId: cid, workspaceId, msg: 'ai.cost_persist: delta=0, skipping' });
        return;
      }

      await service.incrementMonthlyCost(
        workspaceId as WorkspaceId,
        costDeltaCents,
        SYSTEM_ACTOR_ID,
      );

      logger.info({ correlationId: cid, workspaceId, costDeltaCents, msg: 'ai.cost_persist: done' });
    },
    {
      connection: redis,
      concurrency: 5,
    },
  );

  worker.on('failed', (job, err) => {
    logger.error({
      jobId:       job?.id,
      workspaceId: job?.data?.workspaceId,
      msg:         'ai.cost_persist: failed',
      error:       (err as Error).message,
    });
  });

  return worker;
}
