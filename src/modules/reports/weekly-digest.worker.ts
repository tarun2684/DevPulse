/**
 * weekly-digest.worker.ts — BullMQ jobs for Module 6 Weekly Digest.
 *
 * Two job types on the `reports` queue:
 *
 *   reports.weekly.trigger  — one self-rescheduling delayed job per workspace.
 *     Fires on the workspace's weekly_digest_day (1=Mon…7=Sun) at the
 *     workspace's daily_report_time in its IANA timezone (Rules §12.9).
 *     Each run computes the next fire time via computeNextDigestAt() and
 *     re-enqueues itself with the resulting delay — DST transitions are
 *     handled correctly because we never hardcode UTC offsets.
 *     On fire, it resolves the week_start (Monday) and digest_date (the
 *     configured digest day) and enqueues exactly one
 *     reports.weekly.generate job.
 *
 *   reports.weekly.generate — generates the weekly digest for one
 *     (workspace, week_start). Idempotent via report_runs PK
 *     (workspace_id, type='weekly', period_date=week_start).
 *     BullMQ retry policy: 3 attempts, exponential backoff (PRD §5.1
 *     failure handling — same as daily).
 *
 * Idempotency guarantees (Rules §12.3, §12.8):
 *   - Trigger job uses a deterministic jobId so duplicate (re)schedules are
 *     collapsed automatically by BullMQ.
 *   - Generate job uses a deterministic jobId keyed on (workspaceId, weekStart)
 *     so duplicate dispatches for the same workspace-week collapse.
 *   - WeeklyDigestService.generateWeeklyDigest is itself idempotent via
 *     report_runs — even if two generate jobs somehow both start, the second
 *     exits immediately when it sees status='running' or 'complete'.
 */

import type { Job, Queue }          from 'bullmq';
import { DateTime }                 from 'luxon';
import { computeNextDigestAt }      from '../../shared/utils/schedule.js';
import type { WeeklyDigestService } from './weekly-digest.service.js';
import type { WorkspacesRepository } from '../workspaces/workspaces.repository.js';
import type { WorkspaceId }          from '../../shared/types/branded.js';

// ---------------------------------------------------------------------------
// Job data types
// ---------------------------------------------------------------------------

export interface WeeklyTriggerJobData {
  workspaceId:   string;
  correlationId?: string;
}

export interface WeeklyGenerateJobData {
  workspaceId:   string;
  /** Monday of the ISO week ('YYYY-MM-DD'). */
  weekStart:     string;
  /** Workspace-local digest day date ('YYYY-MM-DD'). */
  digestDate:    string;
  correlationId?: string;
}

export interface WeeklyDigestWorkerDeps {
  weeklyService:  WeeklyDigestService;
  workspacesRepo: WorkspacesRepository;
  queue:          Queue<WeeklyTriggerJobData | WeeklyGenerateJobData>;
  logger: {
    info:  (m: string, ctx?: object) => void;
    warn:  (m: string, ctx?: object) => void;
    error: (m: string, ctx?: object) => void;
  };
}

// ---------------------------------------------------------------------------
// Job config factories
// ---------------------------------------------------------------------------

/**
 * BullMQ job config for reports.weekly.generate — 3 attempts, exponential
 * backoff matching the daily reports policy (PRD §5.1).
 */
export function getWeeklyGenerateJobConfig() {
  return {
    attempts:         3,
    backoff:          { type: 'exponential', delay: 5_000 },
    removeOnComplete: { count: 200 },
    removeOnFail:     { count: 100 },
  };
}

/** BullMQ job config for reports.weekly.trigger — single delayed run, re-enqueued on completion. */
export function getWeeklyTriggerJobConfig(delayMs: number) {
  return {
    delay:            delayMs,
    attempts:         3,
    backoff:          { type: 'exponential', delay: 10_000 },
    removeOnComplete: { count: 50 },
    removeOnFail:     { count: 50 },
  };
}

// ---------------------------------------------------------------------------
// Deterministic job IDs (Rules §12.8 — deduplication)
// ---------------------------------------------------------------------------

/** Stable jobId for the per-workspace weekly trigger. */
export function weeklyTriggerJobId(workspaceId: string): string {
  return `reports.weekly.trigger:${workspaceId}`;
}

/**
 * Stable jobId for a (workspace, weekStart) generate run.
 *
 * @example
 * buildWeeklyGenerateJobId('ws-uuid', '2026-06-09')
 * // → 'reports.weekly.generate:ws-uuid:2026-06-09'
 */
export function buildWeeklyGenerateJobId(workspaceId: string, weekStart: string): string {
  return `reports.weekly.generate:${workspaceId}:${weekStart}`;
}

// ---------------------------------------------------------------------------
// Schedule helpers
// ---------------------------------------------------------------------------

/**
 * Resolves the ISO week-start (Monday) for the current workspace-local week.
 *
 * @example
 * resolveWeekStart('Asia/Calcutta')  // → '2026-06-09' if it's any day of that week
 */
export function resolveWeekStart(timezone: string): string {
  const now = DateTime.now().setZone(timezone);
  // ISO week starts on Monday (weekday = 1).
  const monday = now.startOf('week');
  const iso = monday.toISODate();
  if (!iso) throw new Error(`Cannot resolve week start in zone ${timezone}`);
  return iso;
}

/**
 * Given the week_start (Monday) and the workspace's weekly_digest_day (1–7),
 * returns the ISO date of the digest day for that same week.
 *
 * @example
 * resolveDigestDate('2026-06-09', 5)  // → '2026-06-13' (Friday)
 */
export function resolveDigestDate(weekStart: string, weeklyDigestDay: number): string {
  // weekStart is always Monday (weekday 1). Offset = digestDay - 1.
  const offset = weeklyDigestDay - 1; // 0 = Monday, 4 = Friday
  const dt = DateTime.fromISO(weekStart, { zone: 'utc' }).plus({ days: offset });
  const iso = dt.toISODate();
  if (!iso) throw new Error(`Cannot resolve digest date from ${weekStart} + ${offset} days`);
  return iso;
}

// ---------------------------------------------------------------------------
// Scheduling helper (called by workspace creation and schedule changes)
// ---------------------------------------------------------------------------

/**
 * Registers (or re-registers) the reports.weekly.trigger job for a workspace,
 * computing the delay until the next digest day.
 *
 * Idempotent — removes any existing delayed job under the same deterministic
 * jobId before adding the new one (Rules §12.8).
 *
 * No-op if the workspace does not exist or is deleted.
 *
 * @example
 * await scheduleWeeklyDigestTriggerJob(queue, workspacesRepo, wsId);
 */
export async function scheduleWeeklyDigestTriggerJob(
  queue:          Queue<WeeklyTriggerJobData | WeeklyGenerateJobData>,
  workspacesRepo: WorkspacesRepository,
  workspaceId:    WorkspaceId,
  logger?: { warn: (m: string, ctx?: object) => void },
): Promise<void> {
  const ws = await workspacesRepo.findById(workspaceId);
  if (!ws || ws.deleted_at) return;

  const digestTime = ws.daily_report_time.slice(0, 5); // 'HH:MM' from 'HH:MM:SS'
  const nextAt     = computeNextDigestAt(ws.weekly_digest_day, digestTime, ws.timezone);

  const delayMs = Math.max(0, nextAt.toMillis() - Date.now());
  const jobId   = weeklyTriggerJobId(workspaceId);

  await queue.remove(jobId).catch(() => undefined);
  await queue.add(
    'reports.weekly.trigger',
    { workspaceId } satisfies WeeklyTriggerJobData,
    { ...getWeeklyTriggerJobConfig(delayMs), jobId },
  );
}

// ---------------------------------------------------------------------------
// Job handlers
// ---------------------------------------------------------------------------

/** Factory returns the BullMQ processor for reports.weekly.trigger. */
export function createWeeklyTriggerHandler(deps: WeeklyDigestWorkerDeps) {
  const { workspacesRepo, queue, logger } = deps;

  return async (job: Job<WeeklyTriggerJobData>): Promise<void> => {
    const { workspaceId, correlationId } = job.data;
    const ctx = { workspaceId, correlationId, attempt: job.attemptsMade };

    const ws = await workspacesRepo.findById(workspaceId as WorkspaceId);
    if (!ws || ws.deleted_at) {
      logger.info('reports.weekly.trigger: workspace not found or deleted — not rescheduling', ctx);
      return;
    }

    const weekStart  = resolveWeekStart(ws.timezone);
    const digestDate = resolveDigestDate(weekStart, ws.weekly_digest_day);

    logger.info('reports.weekly.trigger: firing', { ...ctx, weekStart, digestDate });

    // Enqueue exactly one generate job for this workspace-week (Rules §12.8).
    await queue.add(
      'reports.weekly.generate',
      { workspaceId, weekStart, digestDate, correlationId } satisfies WeeklyGenerateJobData,
      {
        ...getWeeklyGenerateJobConfig(),
        jobId: buildWeeklyGenerateJobId(workspaceId, weekStart),
      },
    );

    // Re-enqueue the next trigger (recomputed so DST transitions are correct).
    await scheduleWeeklyDigestTriggerJob(queue, workspacesRepo, workspaceId as WorkspaceId, logger);
  };
}

/** Factory returns the BullMQ processor for reports.weekly.generate. */
export function createWeeklyGenerateHandler(deps: WeeklyDigestWorkerDeps) {
  const { weeklyService, logger } = deps;

  return async (job: Job<WeeklyGenerateJobData>): Promise<void> => {
    const { workspaceId, weekStart, digestDate, correlationId } = job.data;
    const ctx = { workspaceId, weekStart, digestDate, correlationId, attempt: job.attemptsMade };

    logger.info('reports.weekly.generate: starting', ctx);

    const result = await weeklyService.generateWeeklyDigest(
      workspaceId as WorkspaceId,
      weekStart,
      digestDate,
    );

    if (result.status === 'suppressed') {
      logger.info('reports.weekly.generate: suppressed', { ...ctx, reason: result.reason });
      return;
    }

    if (result.status === 'skipped') {
      logger.info('reports.weekly.generate: skipped', {
        ...ctx, reason: result.reason, reportId: result.reportId,
      });
      return;
    }

    if (result.status === 'failed') {
      logger.error('reports.weekly.generate: failed', { ...ctx, error: result.error });
      // Throw so BullMQ applies retry policy (3 attempts, exponential backoff).
      // WeeklyDigestService.#recordFailure has already written the failed status
      // + audit log on first failure; subsequent retries simply re-attempt
      // generateWeeklyDigest, which is idempotent.
      throw new Error(result.error);
    }

    logger.info('reports.weekly.generate: delivered', { ...ctx, reportId: result.reportId });
  };
}
