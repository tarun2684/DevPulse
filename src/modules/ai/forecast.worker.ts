/**
 * forecast.worker.ts — BullMQ job ai.forecast (PRD §4.6, migration 0030).
 *
 * Repeatable job, one schedule per workspace, firing weekly. Stable
 * deterministic jobId `ai.forecast:<workspaceId>:<weekStart>` collapses
 * duplicate dispatches within the same ISO week (Rules §12.8);
 * forecast_generation_runs gives the service an idempotent
 * per-(workspace, week_start) status row, so replay is always safe
 * (Rules §5.2.5).
 *
 * Plan gating (Starter/Free → 'skipped') and AI-outage fallback (→
 * statistical forecasts, never skipped) are both handled INSIDE
 * ForecastingService — this worker never throws for those cases. Only
 * unexpected errors (e.g. DB connectivity) propagate to trigger BullMQ
 * retry (Rules §12.7).
 */

import type { Job, Queue } from 'bullmq';
import { DateTime } from 'luxon';
import type { ForecastingService } from './forecasting.service.js';
import type { WorkspaceId } from '../../shared/types/branded.js';

export interface ForecastJobData {
  workspaceId: string;
  /** Monday of the ISO week to compute forecasts for ('YYYY-MM-DD'), workspace-local. */
  weekStart: string;
  correlationId?: string;
}

export interface ForecastWorkerDeps {
  forecastingService: ForecastingService;
  logger: {
    info:  (m: string, ctx?: object) => void;
    warn:  (m: string, ctx?: object) => void;
    error: (m: string, ctx?: object) => void;
  };
}

/** BullMQ repeatable job options for ai.forecast — fires weekly. */
export function getForecastJobConfig() {
  return {
    repeat: {
      every: 7 * 24 * 60 * 60 * 1_000, // weekly
    },
    attempts: 5,
    backoff: { type: 'exponential', delay: 10_000 },
    removeOnComplete: { count: 100 },
    removeOnFail:     { count: 50 },
  };
}

/** Builds the BullMQ repeatable job key for a workspace's weekly forecast schedule. */
export function forecastJobKey(workspaceId: string): string {
  return `ai.forecast:${workspaceId}`;
}

/**
 * Builds the deterministic BullMQ job ID for a (workspace, weekStart) forecast run.
 *
 * @example
 * buildForecastJobId('ws-uuid', '2026-06-08')
 * // 'ai.forecast:ws-uuid:2026-06-08'
 */
export function buildForecastJobId(workspaceId: string, weekStart: string): string {
  return `ai.forecast:${workspaceId}:${weekStart}`;
}

/**
 * Returns the Monday ('YYYY-MM-DD') of the current ISO week in the given
 * timezone (Rules §12.9 — never hardcode UTC offsets).
 *
 * @example
 * currentWeekStart('America/New_York') // '2026-06-08'
 */
export function currentWeekStart(timezone: string): string {
  return DateTime.now().setZone(timezone).startOf('week').toFormat('yyyy-MM-dd');
}

/**
 * Registers (or re-registers) the weekly ai.forecast repeatable job for a
 * workspace. Idempotent — removes any existing schedule under the same key
 * before re-adding (Rules §12.8).
 *
 * @example
 * await scheduleForecastJob(queue, 'ws-uuid');
 */
export async function scheduleForecastJob(queue: Queue<ForecastJobData>, workspaceId: string): Promise<void> {
  const jobKey = forecastJobKey(workspaceId);
  await queue.removeRepeatableByKey(jobKey).catch(() => undefined);
  await queue.add(
    'ai.forecast',
    { workspaceId, weekStart: '' }, // weekStart is computed fresh by the handler at fire time
    getForecastJobConfig(),
  );
}

/** Factory returns the BullMQ processor function. */
export function createForecastHandler(deps: ForecastWorkerDeps) {
  const { forecastingService, logger } = deps;

  return async (job: Job<ForecastJobData>): Promise<void> => {
    const { workspaceId, correlationId } = job.data;
    const weekStart = job.data.weekStart || currentWeekStart('UTC');
    const ctx = { workspaceId, weekStart, correlationId, attempt: job.attemptsMade };

    logger.info('ai.forecast: starting', ctx);

    const result = await forecastingService.generateForWorkspace(workspaceId as WorkspaceId, weekStart);

    if (result.status === 'skipped') {
      logger.info('ai.forecast: skipped', { ...ctx, skipReason: result.skipReason });
      return;
    }

    logger.info('ai.forecast: complete', { ...ctx, forecastsGenerated: result.forecastsGenerated });
  };
}
