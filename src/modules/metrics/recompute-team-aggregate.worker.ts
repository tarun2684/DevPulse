/**
 * recompute-team-aggregate.worker.ts — BullMQ jobs for metrics.recompute_team_aggregate (PRD §3.5).
 *
 * Two repeatable scan/dispatch jobs feed one shared child-job processor:
 *
 *   metrics.recompute_team_aggregate_daily_scan
 *     Hourly (`0 * * * *`). For each active workspace whose local clock has
 *     just crossed midnight (Rules §12.9 — IANA zone via luxon), enqueues
 *     one child job for `period_type = 'daily'`, `period_start = period_end
 *     = yesterday` (the day that just completed in workspace-local time).
 *
 *   metrics.recompute_team_aggregate_weekly_scan
 *     Hourly (`0 * * * *`). Detects Monday-midnight boundary to enqueue one
 *     child job for `period_type = 'weekly'`, covering the ISO week that just
 *     ended (Monday–Sunday in workspace-local time).
 *
 * Both dispatch onto `metrics.recompute_team_aggregate` child jobs with
 * stable IDs `metrics.recompute_team_aggregate:<workspaceId>:<periodType>:<periodStart>`.
 * BullMQ collapses duplicate dispatches; the repository UPSERT makes replay
 * always safe (Rules §5.2.5, §12.8).
 *
 * Team aggregates are workspace-level anonymous data — no ConsentGuard, RBAC-only.
 * No audit log — pure compute job (same documented exception as 3.2/3.3/3.4).
 */

import { DateTime } from 'luxon';
import type { Job, Queue } from 'bullmq';
import type { TeamAggregatesRepository, TeamAggregatePeriodType } from './team-aggregates.repository.js';
import type { WorkspacesRepository } from '../workspaces/workspaces.repository.js';
import type { WorkspaceId } from '../../shared/types/branded.js';
import type { DailyInsightsJobData } from '../ai/daily-insights.worker.js';
import { getDailyInsightsJobConfig, buildDailyInsightsJobId } from '../ai/daily-insights.worker.js';

/** Data carried by the per-(workspace, period) child job. */
export interface RecomputeTeamAggregateJobData {
  workspaceId:    string;
  periodType:     TeamAggregatePeriodType;
  /** Inclusive period start, workspace-local 'YYYY-MM-DD'. */
  periodStart:    string;
  /** Inclusive period end, workspace-local 'YYYY-MM-DD'. */
  periodEnd:      string;
  correlationId?: string;
}

export interface RecomputeTeamAggregateWorkerDeps {
  teamAggregatesRepo:   TeamAggregatesRepository;
  workspacesRepo:       WorkspacesRepository;
  queue:                Pick<Queue<RecomputeTeamAggregateJobData>, 'add'>;
  /** Queue for ai.daily_insights — dispatched after a 'daily' team aggregate completes (PRD §4.2). */
  aiInsightsQueue:      Pick<Queue<DailyInsightsJobData>, 'add'>;
  getWorkspaceTimezone: (workspaceId: WorkspaceId) => Promise<string>;
  logger: {
    info:  (m: string, ctx?: object) => void;
    warn:  (m: string, ctx?: object) => void;
    error: (m: string, ctx?: object) => void;
  };
}

export function getRecomputeTeamAggregateDailyScanJobConfig() {
  return {
    name: 'metrics.recompute_team_aggregate_daily_scan',
    data: {} as Record<string, never>,
    opts: {
      repeat:           { pattern: '0 * * * *' },
      jobId:            'metrics-recompute-team-aggregate-daily-scan-hourly',
      removeOnComplete: 48,
      removeOnFail:     48,
    },
  };
}

export function getRecomputeTeamAggregateWeeklyScanJobConfig() {
  return {
    name: 'metrics.recompute_team_aggregate_weekly_scan',
    data: {} as Record<string, never>,
    opts: {
      repeat:           { pattern: '0 * * * *' },
      jobId:            'metrics-recompute-team-aggregate-weekly-scan-hourly',
      removeOnComplete: 48,
      removeOnFail:     48,
    },
  };
}

export function getRecomputeTeamAggregateJobConfig() {
  return {
    attempts: 5,
    backoff: { type: 'exponential', delay: 10_000 },
    removeOnComplete: { count: 500 },
    removeOnFail:     { count: 200 },
  };
}

/**
 * Builds the deterministic BullMQ job ID for a (workspace, period_type,
 * period_start) team recompute — collapses duplicate dispatches.
 *
 * @example
 * buildRecomputeTeamAggregateJobId('ws-uuid', 'daily', '2026-06-08')
 * // 'metrics.recompute_team_aggregate:ws-uuid:daily:2026-06-08'
 */
export function buildRecomputeTeamAggregateJobId(
  workspaceId: string,
  periodType:  TeamAggregatePeriodType,
  periodStart: string,
): string {
  return `metrics.recompute_team_aggregate:${workspaceId}:${periodType}:${periodStart}`;
}

function isDayBoundaryHour(localNow: DateTime): boolean {
  return localNow.hour === 0;
}

function isWeekBoundaryHour(localNow: DateTime): boolean {
  return localNow.weekday === 1 && localNow.hour === 0;
}

function lastCompletedDay(localNow: DateTime): string {
  return localNow.minus({ days: 1 }).toISODate()!;
}

function lastCompletedWeekStart(localNow: DateTime): string {
  return localNow.startOf('week').minus({ weeks: 1 }).toISODate()!;
}

/** Factory for the daily scan/dispatch processor. */
export function createRecomputeTeamAggregateDailyScanHandler(deps: RecomputeTeamAggregateWorkerDeps) {
  const { workspacesRepo, queue, getWorkspaceTimezone, logger } = deps;

  return async (job: Job<Record<string, never>>): Promise<void> => {
    const ctx = { correlationId: job.id, job: 'metrics.recompute_team_aggregate_daily_scan' };
    logger.info('metrics.recompute_team_aggregate_daily_scan: starting', ctx);

    const workspaces = await workspacesRepo.listActive();
    let dispatched = 0;

    for (const workspace of workspaces) {
      const timezone  = workspace.timezone || (await getWorkspaceTimezone(workspace.id));
      const localNow  = DateTime.now().setZone(timezone);
      if (!localNow.isValid || !isDayBoundaryHour(localNow)) continue;

      const day = lastCompletedDay(localNow);
      const data: RecomputeTeamAggregateJobData = {
        workspaceId: workspace.id, periodType: 'daily',
        periodStart: day, periodEnd: day, correlationId: job.id,
      };
      await queue.add('metrics.recompute_team_aggregate', data, {
        ...getRecomputeTeamAggregateJobConfig(),
        jobId: buildRecomputeTeamAggregateJobId(workspace.id, 'daily', day),
      });
      dispatched += 1;
    }

    logger.info('metrics.recompute_team_aggregate_daily_scan: complete', { ...ctx, dispatched });
  };
}

/** Factory for the weekly scan/dispatch processor. */
export function createRecomputeTeamAggregateWeeklyScanHandler(deps: RecomputeTeamAggregateWorkerDeps) {
  const { workspacesRepo, queue, getWorkspaceTimezone, logger } = deps;

  return async (job: Job<Record<string, never>>): Promise<void> => {
    const ctx = { correlationId: job.id, job: 'metrics.recompute_team_aggregate_weekly_scan' };
    logger.info('metrics.recompute_team_aggregate_weekly_scan: starting', ctx);

    const workspaces = await workspacesRepo.listActive();
    let dispatched = 0;

    for (const workspace of workspaces) {
      const timezone  = workspace.timezone || (await getWorkspaceTimezone(workspace.id));
      const localNow  = DateTime.now().setZone(timezone);
      if (!localNow.isValid || !isWeekBoundaryHour(localNow)) continue;

      const weekStart = lastCompletedWeekStart(localNow);
      const weekEnd   = DateTime.fromISO(weekStart).plus({ days: 6 }).toISODate()!;
      const data: RecomputeTeamAggregateJobData = {
        workspaceId: workspace.id, periodType: 'weekly',
        periodStart: weekStart, periodEnd: weekEnd, correlationId: job.id,
      };
      await queue.add('metrics.recompute_team_aggregate', data, {
        ...getRecomputeTeamAggregateJobConfig(),
        jobId: buildRecomputeTeamAggregateJobId(workspace.id, 'weekly', weekStart),
      });
      dispatched += 1;
    }

    logger.info('metrics.recompute_team_aggregate_weekly_scan: complete', { ...ctx, dispatched });
  };
}

/** Factory for the per-(workspace, period) child-job processor. */
export function createRecomputeTeamAggregateHandler(deps: RecomputeTeamAggregateWorkerDeps) {
  const { teamAggregatesRepo, aiInsightsQueue, getWorkspaceTimezone, logger } = deps;

  return async (job: Job<RecomputeTeamAggregateJobData>): Promise<void> => {
    const { workspaceId, periodType, periodStart, periodEnd, correlationId } = job.data;
    const ctx = { workspaceId, periodType, periodStart, periodEnd, correlationId, attempt: job.attemptsMade };

    logger.info('metrics.recompute_team_aggregate: starting', ctx);

    const timezone = await getWorkspaceTimezone(workspaceId as WorkspaceId);

    const row = await teamAggregatesRepo.recompute({
      workspaceId: workspaceId as WorkspaceId,
      periodType,
      periodStart,
      periodEnd,
      timezone,
    });

    logger.info('metrics.recompute_team_aggregate: complete', {
      ...ctx,
      totalCommits:          row.total_commits,
      activeMembersCount:    row.active_members_count,
      inactiveMembersCount:  row.inactive_members_count,
      busFactor:             row.bus_factor,
      collaborationDensity:  row.collaboration_density,
    });

    // Module 3 daily metrics for this workspace/date are now complete —
    // dispatch ai.daily_insights (PRD §4.2). Weekly aggregates do not
    // trigger insight generation.
    if (periodType === 'daily') {
      const insightsData: DailyInsightsJobData = {
        workspaceId, periodDate: periodStart, correlationId,
      };
      await aiInsightsQueue.add('ai.daily_insights', insightsData, {
        ...getDailyInsightsJobConfig(),
        jobId: buildDailyInsightsJobId(workspaceId, periodStart),
      });
    }
  };
}
