/**
 * recompute-project-aggregate.worker.ts — BullMQ jobs for metrics.recompute_project_aggregate (PRD §3.4).
 *
 * Two repeatable scan/dispatch jobs feed one shared child-job processor:
 *
 *   metrics.recompute_project_aggregate_daily_scan
 *     Hourly (`0 * * * *`). For each active workspace whose local clock has
 *     just crossed midnight (Rules §12.9 — IANA zone via luxon, never a
 *     fixed UTC offset), enqueues one child job per active project for
 *     `period_type = 'daily'`, `period_start = period_end = yesterday`
 *     (the day that just completed in workspace-local time).
 *
 *   metrics.recompute_project_aggregate_weekly_scan
 *     Hourly (`0 * * * *`). Reuses the same Monday-midnight boundary
 *     detection as Module 3.3's weekly scan (see recompute-weekly.worker.ts)
 *     to enqueue one child job per active project for `period_type = 'weekly'`,
 *     `period_start = ` Monday of the ISO week that just ended,
 *     `period_end = period_start + 6`.
 *
 * Both scans dispatch onto the same child job name,
 * `metrics.recompute_project_aggregate`, with a stable job id of
 * `metrics.recompute_project_aggregate:<projectId>:<periodType>:<periodStart>`
 * — BullMQ collapses duplicate dispatches, and the repository UPSERT on
 * (project_id, period_type, period_start) makes replay always safe
 * (Rules §5.2.5, §12.8).
 *
 * Project aggregates are PROJECT-level data — no ConsentGuard check, see
 * project-aggregates.repository.ts header comment. Visibility is RBAC-only.
 */

import { DateTime } from 'luxon';
import type { Job, Queue } from 'bullmq';
import type {
  ProjectAggregatesRepository,
  ProjectAggregatePeriodType,
} from './project-aggregates.repository.js';
import type { ProjectsRepository, ProjectId } from '../projects/projects.repository.js';
import type { WorkspacesRepository } from '../workspaces/workspaces.repository.js';
import type { WorkspaceId } from '../../shared/types/branded.js';

/** Data carried by the per-(project, period) child job. */
export interface RecomputeProjectAggregateJobData {
  workspaceId:    string;
  projectId:      string;
  periodType:     ProjectAggregatePeriodType;
  /** Inclusive period start, workspace-local 'YYYY-MM-DD'. */
  periodStart:    string;
  /** Inclusive period end, workspace-local 'YYYY-MM-DD'. */
  periodEnd:      string;
  correlationId?: string;
}

export interface RecomputeProjectAggregateWorkerDeps {
  projectAggregatesRepo: ProjectAggregatesRepository;
  projectsRepo:          ProjectsRepository;
  workspacesRepo:        WorkspacesRepository;
  /** Queue child (project, period) recompute jobs onto — same `metrics` queue. */
  queue: Pick<Queue<RecomputeProjectAggregateJobData>, 'add'>;
  /** Resolves the IANA timezone for a workspace, identical to other Module 3 workers' resolver. */
  getWorkspaceTimezone: (workspaceId: WorkspaceId) => Promise<string>;
  logger: {
    info:  (m: string, ctx?: object) => void;
    warn:  (m: string, ctx?: object) => void;
    error: (m: string, ctx?: object) => void;
  };
}

/** BullMQ repeatable-job config for the daily scan: metrics.recompute_project_aggregate_daily_scan */
export function getRecomputeProjectAggregateDailyScanJobConfig() {
  return {
    name: 'metrics.recompute_project_aggregate_daily_scan',
    data: {} as Record<string, never>,
    opts: {
      repeat:           { pattern: '0 * * * *' }, // hourly, on the hour, UTC
      jobId:            'metrics-recompute-project-aggregate-daily-scan-hourly',
      removeOnComplete: 48,
      removeOnFail:     48,
    },
  };
}

/** BullMQ repeatable-job config for the weekly scan: metrics.recompute_project_aggregate_weekly_scan */
export function getRecomputeProjectAggregateWeeklyScanJobConfig() {
  return {
    name: 'metrics.recompute_project_aggregate_weekly_scan',
    data: {} as Record<string, never>,
    opts: {
      repeat:           { pattern: '0 * * * *' }, // hourly, on the hour, UTC
      jobId:            'metrics-recompute-project-aggregate-weekly-scan-hourly',
      removeOnComplete: 48,
      removeOnFail:     48,
    },
  };
}

/** BullMQ job config for the per-(project, period) child job. */
export function getRecomputeProjectAggregateJobConfig() {
  return {
    attempts: 5,
    backoff: {
      type:  'exponential',
      delay: 10_000, // 10 s → 20 s → 40 s → 80 s → 160 s
    },
    removeOnComplete: { count: 500 },
    removeOnFail:     { count: 200 },
  };
}

/**
 * Builds the deterministic BullMQ job ID for a (project, period_type,
 * period_start) recompute, letting BullMQ collapse duplicate dispatches
 * (e.g. both scans firing in the same hour) into one queued job.
 *
 * @example
 * const jobId = buildRecomputeProjectAggregateJobId('proj-uuid', 'daily', '2026-06-07');
 * // 'metrics.recompute_project_aggregate:proj-uuid:daily:2026-06-07'
 */
export function buildRecomputeProjectAggregateJobId(
  projectId:   string,
  periodType:  ProjectAggregatePeriodType,
  periodStart: string,
): string {
  return `metrics.recompute_project_aggregate:${projectId}:${periodType}:${periodStart}`;
}

/** True only for the single hourly tick observing workspace-local midnight — "yesterday just completed". */
function isDayBoundaryHour(localNow: DateTime): boolean {
  return localNow.hour === 0;
}

/** True only for the single hourly tick observing workspace-local Monday midnight — "the week just ended". */
function isWeekBoundaryHour(localNow: DateTime): boolean {
  return localNow.weekday === 1 && localNow.hour === 0;
}

/** Returns the 'YYYY-MM-DD' calendar date that just completed in workspace-local time. */
function lastCompletedDay(localNow: DateTime): string {
  return localNow.minus({ days: 1 }).toISODate()!;
}

/** Returns the Monday ('YYYY-MM-DD') of the ISO week that just ended in workspace-local time. */
function lastCompletedWeekStart(localNow: DateTime): string {
  const currentWeekMonday = localNow.startOf('week'); // luxon: ISO week starts Monday
  return currentWeekMonday.minus({ weeks: 1 }).toISODate()!;
}

async function dispatchForActiveProjects(
  deps:        RecomputeProjectAggregateWorkerDeps,
  workspaceId: WorkspaceId,
  periodType:  ProjectAggregatePeriodType,
  periodStart: string,
  periodEnd:   string,
  correlationId: string | undefined,
): Promise<number> {
  const { projectsRepo, queue } = deps;
  let queued = 0;
  let cursorName: string | null = null;
  let cursorId:   ProjectId | null = null;

  for (;;) {
    const page = await projectsRepo.listForWorkspace(workspaceId, 'active', cursorName, cursorId, 100);
    if (page.length === 0) break;

    for (const project of page) {
      const data: RecomputeProjectAggregateJobData = {
        workspaceId,
        projectId: project.id,
        periodType,
        periodStart,
        periodEnd,
        correlationId,
      };
      await queue.add('metrics.recompute_project_aggregate', data, {
        ...getRecomputeProjectAggregateJobConfig(),
        jobId: buildRecomputeProjectAggregateJobId(project.id, periodType, periodStart),
      });
      queued += 1;
    }

    if (page.length < 100) break;
    const last = page[page.length - 1]!;
    cursorName = last.name;
    cursorId   = last.id;
  }

  return queued;
}

/** Factory returns the BullMQ processor function for the daily scan/dispatch job. */
export function createRecomputeProjectAggregateDailyScanHandler(deps: RecomputeProjectAggregateWorkerDeps) {
  const { workspacesRepo, getWorkspaceTimezone, logger } = deps;

  return async (job: Job<Record<string, never>>): Promise<void> => {
    const ctx = { correlationId: job.id, job: 'metrics.recompute_project_aggregate_daily_scan' };
    logger.info('metrics.recompute_project_aggregate_daily_scan: starting', ctx);

    const workspaces = await workspacesRepo.listActive();
    let workspacesDue  = 0;
    let childrenQueued = 0;

    for (const workspace of workspaces) {
      const timezone = workspace.timezone || (await getWorkspaceTimezone(workspace.id));
      const localNow = DateTime.now().setZone(timezone);
      if (!localNow.isValid || !isDayBoundaryHour(localNow)) continue;

      workspacesDue += 1;
      const day = lastCompletedDay(localNow);
      childrenQueued += await dispatchForActiveProjects(
        deps, workspace.id, 'daily', day, day, job.id,
      );
    }

    logger.info('metrics.recompute_project_aggregate_daily_scan: complete', { ...ctx, workspacesDue, childrenQueued });
  };
}

/** Factory returns the BullMQ processor function for the weekly scan/dispatch job. */
export function createRecomputeProjectAggregateWeeklyScanHandler(deps: RecomputeProjectAggregateWorkerDeps) {
  const { workspacesRepo, getWorkspaceTimezone, logger } = deps;

  return async (job: Job<Record<string, never>>): Promise<void> => {
    const ctx = { correlationId: job.id, job: 'metrics.recompute_project_aggregate_weekly_scan' };
    logger.info('metrics.recompute_project_aggregate_weekly_scan: starting', ctx);

    const workspaces = await workspacesRepo.listActive();
    let workspacesDue  = 0;
    let childrenQueued = 0;

    for (const workspace of workspaces) {
      const timezone = workspace.timezone || (await getWorkspaceTimezone(workspace.id));
      const localNow = DateTime.now().setZone(timezone);
      if (!localNow.isValid || !isWeekBoundaryHour(localNow)) continue;

      workspacesDue += 1;
      const weekStart = lastCompletedWeekStart(localNow);
      const weekEnd   = DateTime.fromISO(weekStart).plus({ days: 6 }).toISODate()!;
      childrenQueued += await dispatchForActiveProjects(
        deps, workspace.id, 'weekly', weekStart, weekEnd, job.id,
      );
    }

    logger.info('metrics.recompute_project_aggregate_weekly_scan: complete', { ...ctx, workspacesDue, childrenQueued });
  };
}

/** Factory returns the BullMQ processor function for the per-(project, period) child job. */
export function createRecomputeProjectAggregateHandler(deps: RecomputeProjectAggregateWorkerDeps) {
  const { projectAggregatesRepo, getWorkspaceTimezone, logger } = deps;

  return async (job: Job<RecomputeProjectAggregateJobData>): Promise<void> => {
    const { workspaceId, projectId, periodType, periodStart, periodEnd, correlationId } = job.data;
    const ctx = {
      workspaceId, projectId, periodType, periodStart, periodEnd,
      correlationId, attempt: job.attemptsMade,
    };

    logger.info('metrics.recompute_project_aggregate: starting', ctx);

    const timezone = await getWorkspaceTimezone(workspaceId as WorkspaceId);

    const row = await projectAggregatesRepo.recompute({
      workspaceId: workspaceId as WorkspaceId,
      projectId:   projectId as ProjectId,
      periodType,
      periodStart,
      periodEnd,
      timezone,
    });

    logger.info('metrics.recompute_project_aggregate: complete', {
      ...ctx,
      totalCommits:       row.total_commits,
      activeContributors: row.active_contributors,
      concentrationIndex: row.concentration_index,
    });
  };
}
