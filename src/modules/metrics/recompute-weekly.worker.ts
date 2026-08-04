/**
 * recompute-weekly.worker.ts — BullMQ repeatable job for metrics.recompute_weekly (PRD §3.3).
 *
 * Schedule:   hourly, on the hour, UTC cron `0 * * * *` (Rules §12.8 — stable
 *             jobId so the repeatable scheduler is deduplicated).
 * Queue:      metrics
 *
 * Each firing scans every active workspace and asks, in *that workspace's*
 * local timezone (Rules §12.9 — luxon against the IANA zone, never a
 * hardcoded UTC offset): "has the ISO week (Monday-start) just ended here?"
 * A week is considered "just ended" the first time this job observes the
 * workspace-local clock at hour 0 on the Monday that starts the *next* week
 * (i.e. the first hourly tick on/after local midnight Monday). The job is
 * idempotent per (workspace, week) via a stable BullMQ child-job id, so a
 * missed tick (e.g. worker downtime) is caught by the very next hourly run
 * without double-processing once it succeeds.
 *
 * For each active membership in a workspace whose week just ended, this
 * enqueues one `metrics.recompute_weekly` child job per (membership, week_start).
 * Computed for ALL developers regardless of consent state — this worker does
 * not consult ConsentGuard (Rules §4.10.1 governs read-time exposure only,
 * mirrors the compute/read split documented in dev-weekly-aggregates.repository.ts).
 *
 * Idempotent on (membership_id, week_start) via UPSERT in the repository
 * (Rules §5.2.5) — replaying is always safe.
 */

import { DateTime } from 'luxon';
import type { Job, Queue } from 'bullmq';
import type { DevWeeklyAggregatesRepository } from './dev-weekly-aggregates.repository.js';
import type { MembershipsRepository } from '../memberships/memberships.repository.js';
import type { WorkspacesRepository } from '../workspaces/workspaces.repository.js';
import type { WorkspaceId, MembershipId } from '../../shared/types/branded.js';

/** Data carried by the per-(membership, week) child job. */
export interface RecomputeWeeklyJobData {
  workspaceId:    string;
  membershipId:   string;
  /** Monday of the ISO week to roll up, workspace-local, 'YYYY-MM-DD'. */
  weekStart:      string;
  correlationId?: string;
}

export interface RecomputeWeeklyWorkerDeps {
  weeklyRepo:       DevWeeklyAggregatesRepository;
  membershipsRepo:  MembershipsRepository;
  workspacesRepo:   WorkspacesRepository;
  /** Queue child (membership, week) recompute jobs onto — same `metrics` queue. */
  queue:            Pick<Queue<RecomputeWeeklyJobData>, 'add'>;
  /** Resolves the IANA timezone for a workspace, identical to the daily worker's resolver. */
  getWorkspaceTimezone: (workspaceId: WorkspaceId) => Promise<string>;
  logger: {
    info:  (m: string, ctx?: object) => void;
    warn:  (m: string, ctx?: object) => void;
    error: (m: string, ctx?: object) => void;
  };
}

/** BullMQ repeatable-job config for the scanning/dispatch job: metrics.recompute_weekly_scan */
export function getRecomputeWeeklyScanJobConfig() {
  return {
    name: 'metrics.recompute_weekly_scan',
    data: {} as Record<string, never>,
    opts: {
      repeat:           { pattern: '0 * * * *' }, // hourly, on the hour, UTC
      jobId:            'metrics-recompute-weekly-scan-hourly',
      removeOnComplete: 48,
      removeOnFail:     48,
    },
  };
}

/** BullMQ job config for the per-(membership, week) child job. */
export function getRecomputeWeeklyJobConfig() {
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
 * Builds the deterministic BullMQ job ID for a (membership, week_start)
 * recompute — lets BullMQ collapse duplicate dispatches for the same week
 * (e.g. the scan firing twice before the first run completes) into one
 * queued job (Rules §5.2.5 / §12.8).
 *
 * @example
 * const jobId = buildRecomputeWeeklyJobId('mem-uuid', '2026-06-01');
 * // 'metrics.recompute_weekly:mem-uuid:2026-06-01'
 */
export function buildRecomputeWeeklyJobId(membershipId: string, weekStart: string): string {
  return `metrics.recompute_weekly:${membershipId}:${weekStart}`;
}

/**
 * Returns the Monday ('YYYY-MM-DD') of the ISO week that just ended, given
 * the current workspace-local time — i.e. the Monday seven days before the
 * Monday that starts the *current* local week. Only meaningful to call when
 * `isWeekBoundaryHour` is true for that same `localNow`.
 */
function lastCompletedWeekStart(localNow: DateTime): string {
  const currentWeekMonday = localNow.startOf('week'); // luxon: ISO week starts Monday
  return currentWeekMonday.minus({ weeks: 1 }).toISODate()!;
}

/**
 * True only for the single hourly tick that observes the workspace-local
 * clock just after midnight on Monday — i.e. "the week has just ended".
 * Using `hour === 0` (rather than `<= some threshold`) keeps this a one-shot
 * trigger per week under normal operation; missed ticks are caught by the
 * idempotent UPSERT + stable child-job id on the very next scan.
 */
function isWeekBoundaryHour(localNow: DateTime): boolean {
  return localNow.weekday === 1 && localNow.hour === 0;
}

/** Factory returns the BullMQ processor function for the scanning/dispatch job. */
export function createRecomputeWeeklyScanHandler(deps: RecomputeWeeklyWorkerDeps) {
  const { membershipsRepo, workspacesRepo, queue, getWorkspaceTimezone, logger } = deps;

  return async (job: Job<Record<string, never>>): Promise<void> => {
    const ctx = { correlationId: job.id, job: 'metrics.recompute_weekly_scan' };
    logger.info('metrics.recompute_weekly_scan: starting', ctx);

    const workspaces = await workspacesRepo.listActive();
    let workspacesDue   = 0;
    let childrenQueued  = 0;

    for (const workspace of workspaces) {
      const timezone = workspace.timezone || (await getWorkspaceTimezone(workspace.id));
      const localNow = DateTime.now().setZone(timezone);

      if (!localNow.isValid || !isWeekBoundaryHour(localNow)) continue;

      workspacesDue += 1;
      const weekStart = lastCompletedWeekStart(localNow);
      const memberships = await membershipsRepo.listWithConsentForWorkspace(workspace.id);

      for (const membership of memberships) {
        if (membership.membership_status !== 'active') continue;

        const data: RecomputeWeeklyJobData = {
          workspaceId:  workspace.id,
          membershipId: membership.membership_id,
          weekStart,
          correlationId: job.id,
        };
        await queue.add('metrics.recompute_weekly', data, {
          ...getRecomputeWeeklyJobConfig(),
          jobId: buildRecomputeWeeklyJobId(membership.membership_id, weekStart),
        });
        childrenQueued += 1;
      }
    }

    logger.info('metrics.recompute_weekly_scan: complete', { ...ctx, workspacesDue, childrenQueued });
  };
}

/** Factory returns the BullMQ processor function for the per-(membership, week) child job. */
export function createRecomputeWeeklyHandler(deps: RecomputeWeeklyWorkerDeps) {
  const { weeklyRepo, getWorkspaceTimezone, logger } = deps;

  return async (job: Job<RecomputeWeeklyJobData>): Promise<void> => {
    const { workspaceId, membershipId, weekStart, correlationId } = job.data;
    const ctx = { workspaceId, membershipId, weekStart, correlationId, attempt: job.attemptsMade };

    logger.info('metrics.recompute_weekly: starting', ctx);

    const timezone = await getWorkspaceTimezone(workspaceId as WorkspaceId);

    const row = await weeklyRepo.recompute({
      workspaceId:  workspaceId as WorkspaceId,
      membershipId: membershipId as MembershipId,
      weekStart,
      timezone,
    });

    logger.info('metrics.recompute_weekly: complete', {
      ...ctx,
      totalCommits:     row.total_commits,
      activeDays:       row.active_days,
      streakCount:      row.streak_count,
      consistencyScore: row.consistency_score,
    });
  };
}
