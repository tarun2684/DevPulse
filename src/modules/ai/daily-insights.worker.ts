/**
 * daily-insights.worker.ts — BullMQ job ai.daily_insights (PRD §4.2).
 *
 * Dispatched from recompute-team-aggregate.worker.ts's daily child-job
 * handler immediately after the team aggregate for `period_type = 'daily'`
 * is recomputed for a workspace — i.e. once Module 3 daily metrics for that
 * workspace/date are known to be complete.
 *
 * Stable jobId `ai.daily_insights:<workspaceId>:<date>` collapses duplicate
 * dispatches (Rules §12.8); insight_generation_runs gives the service an
 * idempotent per-(workspace, date) status row, so replay is always safe
 * (Rules §5.2.5).
 *
 * AI provider outage / cost-cap exhaustion is handled INSIDE
 * DailyInsightsService (run marked 'skipped') — this worker never throws for
 * those cases, so it never blocks daily metrics or dashboards (Rules §9.11).
 * Only unexpected errors (e.g. DB connectivity) propagate to trigger BullMQ
 * retry.
 */

import type { Job } from 'bullmq';
import type { DailyInsightsService } from './daily-insights.service.js';
import type { WorkspaceId } from '../../shared/types/branded.js';

export interface DailyInsightsJobData {
  workspaceId: string;
  /** Workspace-local calendar date the daily metrics were computed for ('YYYY-MM-DD'). */
  periodDate: string;
  correlationId?: string;
}

export interface DailyInsightsWorkerDeps {
  dailyInsightsService: DailyInsightsService;
  logger: {
    info:  (m: string, ctx?: object) => void;
    warn:  (m: string, ctx?: object) => void;
    error: (m: string, ctx?: object) => void;
  };
}

/** BullMQ job config for ai.daily_insights. */
export function getDailyInsightsJobConfig() {
  return {
    attempts: 5,
    backoff: { type: 'exponential', delay: 10_000 },
    removeOnComplete: { count: 500 },
    removeOnFail:     { count: 200 },
  };
}

/**
 * Builds the deterministic BullMQ job ID for a (workspace, date) insight run.
 *
 * @example
 * buildDailyInsightsJobId('ws-uuid', '2026-06-12')
 * // 'ai.daily_insights:ws-uuid:2026-06-12'
 */
export function buildDailyInsightsJobId(workspaceId: string, periodDate: string): string {
  return `ai.daily_insights:${workspaceId}:${periodDate}`;
}

/** Factory returns the BullMQ processor function. */
export function createDailyInsightsHandler(deps: DailyInsightsWorkerDeps) {
  const { dailyInsightsService, logger } = deps;

  return async (job: Job<DailyInsightsJobData>): Promise<void> => {
    const { workspaceId, periodDate, correlationId } = job.data;
    const ctx = { workspaceId, periodDate, correlationId, attempt: job.attemptsMade };

    logger.info('ai.daily_insights: starting', ctx);

    const result = await dailyInsightsService.generateForWorkspaceAndDate(
      workspaceId as WorkspaceId,
      periodDate,
    );

    if (result.status === 'skipped') {
      logger.info('ai.daily_insights: skipped', { ...ctx, skipReason: result.skipReason });
      return;
    }

    logger.info('ai.daily_insights: complete', { ...ctx, insightsGenerated: result.insightsGenerated });
  };
}
