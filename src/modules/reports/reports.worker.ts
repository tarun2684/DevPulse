/**
 * reports.worker.ts — BullMQ jobs for Module 5.1 Daily Report Engine.
 *
 * Two job types on the `reports` queue:
 *
 *   reports.daily.trigger  — one self-rescheduling delayed job per workspace.
 *     Fires at `daily_report_time` in the workspace's IANA timezone (Rules
 *     §12.9). Because the next fire time depends on DST transitions and the
 *     holiday calendar (which can change between runs), this is NOT a fixed
 *     BullMQ `repeat.every`/cron schedule — instead each run computes its own
 *     next fire time via computeNextReportAt() and re-enqueues itself with
 *     the resulting `delay` (Rules §12.9 — never hardcode UTC offsets).
 *     On fire, it enqueues exactly one reports.daily.generate job for the
 *     resolved period_date.
 *
 *   reports.daily.generate — generates the report for one
 *     (workspace, period_date). Idempotent via report_runs (Rules §5.2.5).
 *     BullMQ default retry policy: 3 attempts, exponential backoff (PRD
 *     §5.1 failure handling). ReportsService.generateDailyReport() never
 *     throws for expected "suppressed" cases (weekend/holiday) — only
 *     unexpected errors propagate to trigger a BullMQ retry, after which
 *     ReportsService.#recordFailure has already written the failed status +
 *     audit log on the FIRST failure (subsequent retries simply re-attempt
 *     generateDailyReport, which is itself idempotent).
 */

import type { Job, Queue } from 'bullmq';
import type { ReportsService } from './reports.service.js';
import { resolvePeriodDate } from './reports.service.js';
import { computeNextReportAt } from '../../shared/utils/schedule.js';
import type { WorkspacesRepository } from '../workspaces/workspaces.repository.js';
import type { HolidayCalendarRepository } from '../report-schedule/holiday-calendar.repository.js';
import type { WorkspaceId } from '../../shared/types/branded.js';

export interface ReportTriggerJobData {
  workspaceId: string;
  correlationId?: string;
}

export interface ReportGenerateJobData {
  workspaceId: string;
  /** Workspace-local calendar date the report covers ('YYYY-MM-DD'). */
  periodDate: string;
  correlationId?: string;
}

export interface ReportsWorkerDeps {
  reportsService:  ReportsService;
  workspacesRepo:  WorkspacesRepository;
  holidayRepo:     HolidayCalendarRepository;
  queue:           Queue<ReportTriggerJobData | ReportGenerateJobData>;
  logger: {
    info:  (m: string, ctx?: object) => void;
    warn:  (m: string, ctx?: object) => void;
    error: (m: string, ctx?: object) => void;
  };
}

/** BullMQ job config for reports.daily.generate — 3 attempts, exponential backoff (PRD §5.1). */
export function getReportGenerateJobConfig() {
  return {
    attempts: 3,
    backoff: { type: 'exponential', delay: 5_000 },
    removeOnComplete: { count: 200 },
    removeOnFail:     { count: 100 },
  };
}

/** BullMQ job config for reports.daily.trigger — single delayed run, re-enqueued on completion. */
export function getReportTriggerJobConfig(delayMs: number) {
  return {
    delay: delayMs,
    attempts: 3,
    backoff: { type: 'exponential', delay: 10_000 },
    removeOnComplete: { count: 50 },
    removeOnFail:     { count: 50 },
  };
}

/** Deterministic jobId for the per-workspace trigger — collapses duplicate (re)schedules. */
export function reportTriggerJobId(workspaceId: string): string {
  return `reports.daily.trigger:${workspaceId}`;
}

/**
 * Deterministic jobId for a (workspace, periodDate) generate run — collapses
 * duplicate dispatches within the same workspace-day (Rules §12.8).
 *
 * @example
 * buildReportGenerateJobId('ws-uuid', '2026-06-13')
 * // 'reports.daily.generate:ws-uuid:2026-06-13'
 */
export function buildReportGenerateJobId(workspaceId: string, periodDate: string): string {
  return `reports.daily.generate:${workspaceId}:${periodDate}`;
}

/**
 * Registers (or re-registers) the reports.daily.trigger job for a workspace,
 * computing the delay until the next valid trigger time from the workspace's
 * current schedule (timezone, daily_report_time, working_days, holidays).
 *
 * Idempotent — removes any existing delayed job under the same deterministic
 * jobId before adding the new one, so re-registration after a schedule change
 * (report-schedule.service.ts) or a workspace-creation flow is always safe
 * (Rules §12.8).
 *
 * No-op (with a warning) if computeNextReportAt() returns null (no valid
 * working/non-holiday day within the next 14 days — pathological config).
 *
 * @example
 * await scheduleDailyReportTriggerJob(queue, workspacesRepo, holidayRepo, wsId);
 */
export async function scheduleDailyReportTriggerJob(
  queue:          Queue<ReportTriggerJobData | ReportGenerateJobData>,
  workspacesRepo: WorkspacesRepository,
  holidayRepo:    HolidayCalendarRepository,
  workspaceId:    WorkspaceId,
  logger?: { warn: (m: string, ctx?: object) => void },
): Promise<void> {
  const ws = await workspacesRepo.findById(workspaceId);
  if (!ws || ws.deleted_at) return;

  const holidayDates = await holidayRepo.listDatesForWorkspace(workspaceId);
  const nextAt = computeNextReportAt({
    timezone:        ws.timezone,
    dailyReportTime: ws.daily_report_time.slice(0, 5),
    workingDays:     ws.working_days,
    holidayDates,
  });

  const jobId = reportTriggerJobId(workspaceId);
  await queue.remove(jobId).catch(() => undefined);

  if (!nextAt) {
    logger?.warn('reports.daily.trigger: no valid trigger day found within 14 days', { workspaceId });
    return;
  }

  const delayMs = Math.max(0, nextAt.toMillis() - Date.now());
  await queue.add(
    'reports.daily.trigger',
    { workspaceId },
    { ...getReportTriggerJobConfig(delayMs), jobId },
  );
}

/** Factory returns the BullMQ processor for reports.daily.trigger. */
export function createReportTriggerHandler(deps: ReportsWorkerDeps) {
  const { workspacesRepo, holidayRepo, queue, logger } = deps;

  return async (job: Job<ReportTriggerJobData>): Promise<void> => {
    const { workspaceId, correlationId } = job.data;
    const ctx = { workspaceId, correlationId, attempt: job.attemptsMade };

    const ws = await workspacesRepo.findById(workspaceId as WorkspaceId);
    if (!ws || ws.deleted_at) {
      logger.info('reports.daily.trigger: workspace not found or deleted, not rescheduling', ctx);
      return;
    }

    const periodDate = resolvePeriodDate({ now: new Date(), timezone: ws.timezone });

    logger.info('reports.daily.trigger: firing', { ...ctx, periodDate });

    await queue.add(
      'reports.daily.generate',
      { workspaceId, periodDate, correlationId } satisfies ReportGenerateJobData,
      { ...getReportGenerateJobConfig(), jobId: buildReportGenerateJobId(workspaceId, periodDate) },
    );

    // Re-enqueue the next trigger (Rules §12.9 — recomputed each run so DST
    // transitions and newly-declared holidays are always reflected).
    await scheduleDailyReportTriggerJob(queue, workspacesRepo, holidayRepo, workspaceId as WorkspaceId, logger);
  };
}

/** Factory returns the BullMQ processor for reports.daily.generate. */
export function createReportGenerateHandler(deps: ReportsWorkerDeps) {
  const { reportsService, logger } = deps;

  return async (job: Job<ReportGenerateJobData>): Promise<void> => {
    const { workspaceId, periodDate, correlationId } = job.data;
    const ctx = { workspaceId, periodDate, correlationId, attempt: job.attemptsMade };

    logger.info('reports.daily.generate: starting', ctx);

    const result = await reportsService.generateDailyReport(workspaceId as WorkspaceId, periodDate);

    if (result.status === 'suppressed') {
      logger.info('reports.daily.generate: suppressed', { ...ctx, reason: result.reason });
      return;
    }

    if (result.status === 'skipped') {
      logger.info('reports.daily.generate: skipped', { ...ctx, reason: result.reason, reportId: result.reportId });
      return;
    }

    if (result.status === 'failed') {
      logger.error('reports.daily.generate: failed', { ...ctx, error: result.error });
      // Throw so BullMQ applies its retry policy (3 attempts, exponential
      // backoff). The failure + audit log were already recorded by
      // ReportsService.#recordFailure.
      throw new Error(result.error);
    }

    logger.info('reports.daily.generate: delivered', { ...ctx, reportId: result.reportId });
  };
}
