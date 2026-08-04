/**
 * inactivity.worker.ts — BullMQ jobs for Module 8.1 Inactivity Detection.
 *
 * Two job types on the `anomaly` queue, mirroring the reports.daily.trigger
 * / reports.daily.generate split (reports.worker.ts):
 *
 *   anomaly.inactivity.trigger  — one self-rescheduling delayed job per
 *     workspace. Fires 1 hour AFTER the workspace's `daily_report_time` in
 *     its IANA timezone (Rules §12.9) — this guarantees Module 3's
 *     dev_daily_aggregates for "yesterday" has already been computed by the
 *     metrics.recompute_daily worker before the inactivity check reads it
 *     (the daily report itself depends on the same aggregates and fires at
 *     daily_report_time, so checking 1 hour later is a safe ordering
 *     margin). Like the report trigger, this is NOT a fixed
 *     `repeat.every`/cron schedule — each run recomputes its own next fire
 *     time via computeNextReportAt() (offset by 1 hour) so DST transitions
 *     and newly-declared holidays are always reflected.
 *
 *   anomaly.inactivity.check — runs InactivityDetectionService for one
 *     (workspace, checkDate). Idempotent via inactivity_detection_runs
 *     (migration 0048, Rules §5.2.5/§12.3). Default retry: 3 attempts,
 *     exponential backoff (Rules §12.7).
 */

import type { Job, Queue } from 'bullmq';
import { DateTime } from 'luxon';
import type { InactivityDetectionService } from './inactivity-detection.service.js';
import type { AnomalyRepository } from './anomaly.repository.js';
import { computeNextReportAt } from '../../shared/utils/schedule.js';
import type { WorkspacesRepository } from '../workspaces/workspaces.repository.js';
import type { HolidayCalendarRepository } from '../report-schedule/holiday-calendar.repository.js';
import type { WorkspaceId } from '../../shared/types/branded.js';
import type { PlanResolver } from '../../shared/billing/plan-limits.js';
import { getCapabilities } from '../billing/plans.js';

export interface InactivityTriggerJobData {
  workspaceId: string;
  correlationId?: string;
}

export interface InactivityCheckJobData {
  workspaceId: string;
  /** Workspace-local calendar date being checked ('YYYY-MM-DD') — normally yesterday relative to the trigger's local fire time. */
  checkDate: string;
  correlationId?: string;
}

export interface InactivityWorkerDeps {
  inactivityService: InactivityDetectionService;
  anomalyRepo:        AnomalyRepository;
  workspacesRepo:      WorkspacesRepository;
  holidayRepo:        HolidayCalendarRepository;
  planResolver:       PlanResolver;
  queue: Queue<InactivityTriggerJobData | InactivityCheckJobData>;
  logger: {
    info:  (m: string, ctx?: object) => void;
    warn:  (m: string, ctx?: object) => void;
    error: (m: string, ctx?: object) => void;
  };
}

const TRIGGER_OFFSET_MINUTES = 60; // fire 1 hour after daily_report_time

/** BullMQ job config for anomaly.inactivity.check — 3 attempts, exponential backoff (Rules §12.7). */
export function getInactivityCheckJobConfig() {
  return {
    attempts: 3,
    backoff: { type: 'exponential', delay: 5_000 },
    removeOnComplete: { count: 200 },
    removeOnFail:     { count: 100 },
  };
}

/** BullMQ job config for anomaly.inactivity.trigger — single delayed run, re-enqueued on completion. */
export function getInactivityTriggerJobConfig(delayMs: number) {
  return {
    delay: delayMs,
    attempts: 3,
    backoff: { type: 'exponential', delay: 10_000 },
    removeOnComplete: { count: 50 },
    removeOnFail:     { count: 50 },
  };
}

/** Deterministic jobId for the per-workspace trigger — collapses duplicate (re)schedules (Rules §12.8). */
export function inactivityTriggerJobId(workspaceId: string): string {
  return `anomaly.inactivity.trigger:${workspaceId}`;
}

/**
 * Deterministic jobId for a (workspace, checkDate) check run — collapses
 * duplicate dispatches within the same workspace-day (Rules §12.8).
 *
 * @example
 * buildInactivityCheckJobId('ws-uuid', '2026-06-19')
 * // 'anomaly.inactivity.check:ws-uuid:2026-06-19'
 */
export function buildInactivityCheckJobId(workspaceId: string, checkDate: string): string {
  return `anomaly.inactivity.check:${workspaceId}:${checkDate}`;
}

/**
 * Computes the next trigger time: the next valid computeNextReportAt()
 * result (working day, non-holiday, at daily_report_time), plus
 * TRIGGER_OFFSET_MINUTES. Because computeNextReportAt() already resolves
 * DST and holiday-skip correctly for `daily_report_time`, adding a fixed
 * offset in minutes (not re-deriving a separate local hour) keeps this
 * exactly in lockstep with the report schedule without duplicating that
 * resolution logic (Rules §12.9 — no hardcoded UTC offsets; the offset here
 * is a relative minute delta applied to an already-correctly-localized
 * DateTime, not a UTC offset).
 *
 * @example
 * const nextAt = computeNextInactivityTriggerAt({
 *   timezone: 'Asia/Calcutta', dailyReportTime: '09:00',
 *   workingDays: [1,2,3,4,5], holidayDates: [],
 * });
 * // → DateTime in UTC representing 10:00 IST on the next valid working day
 */
export function computeNextInactivityTriggerAt(config: {
  timezone: string; dailyReportTime: string; workingDays: number[]; holidayDates: string[];
}): DateTime | null {
  const reportAt = computeNextReportAt(config);
  if (!reportAt) return null;
  return reportAt.plus({ minutes: TRIGGER_OFFSET_MINUTES });
}

/**
 * Registers (or re-registers) the anomaly.inactivity.trigger job for a
 * workspace. Idempotent — removes any existing delayed job under the same
 * deterministic jobId before adding the new one (Rules §12.8), so
 * re-registration after a report-schedule change is always safe.
 *
 * @example
 * await scheduleInactivityTriggerJob(queue, workspacesRepo, holidayRepo, wsId);
 */
export async function scheduleInactivityTriggerJob(
  queue:          Queue<InactivityTriggerJobData | InactivityCheckJobData>,
  workspacesRepo: WorkspacesRepository,
  holidayRepo:    HolidayCalendarRepository,
  workspaceId:    WorkspaceId,
  logger?: { warn: (m: string, ctx?: object) => void },
): Promise<void> {
  const ws = await workspacesRepo.findById(workspaceId);
  if (!ws || ws.deleted_at) return;

  const holidayDates = await holidayRepo.listDatesForWorkspace(workspaceId);
  const nextAt = computeNextInactivityTriggerAt({
    timezone:        ws.timezone,
    dailyReportTime: ws.daily_report_time.slice(0, 5),
    workingDays:     ws.working_days,
    holidayDates,
  });

  const jobId = inactivityTriggerJobId(workspaceId);
  await queue.remove(jobId).catch(() => undefined);

  if (!nextAt) {
    logger?.warn('anomaly.inactivity.trigger: no valid trigger day found within 14 days', { workspaceId });
    return;
  }

  const delayMs = Math.max(0, nextAt.toMillis() - Date.now());
  await queue.add(
    'anomaly.inactivity.trigger',
    { workspaceId },
    { ...getInactivityTriggerJobConfig(delayMs), jobId },
  );
}

/** Factory returns the BullMQ processor for anomaly.inactivity.trigger. */
export function createInactivityTriggerHandler(deps: InactivityWorkerDeps) {
  const { workspacesRepo, holidayRepo, queue, logger } = deps;

  return async (job: Job<InactivityTriggerJobData>): Promise<void> => {
    const { workspaceId, correlationId } = job.data;
    const ctx = { workspaceId, correlationId, attempt: job.attemptsMade };

    const ws = await workspacesRepo.findById(workspaceId as WorkspaceId);
    if (!ws || ws.deleted_at) {
      logger.info('anomaly.inactivity.trigger: workspace not found or deleted, not rescheduling', ctx);
      return;
    }

    // "Yesterday" in workspace-local time — Module 3 daily aggregates for
    // this date must already be computed by the time this trigger fires
    // (1 hour after daily_report_time, by which point the prior day's
    // metrics pipeline has run).
    const checkDate = DateTime.now().setZone(ws.timezone).minus({ days: 1 }).toFormat('yyyy-MM-dd');

    logger.info('anomaly.inactivity.trigger: firing', { ...ctx, checkDate });

    await queue.add(
      'anomaly.inactivity.check',
      { workspaceId, checkDate, correlationId } satisfies InactivityCheckJobData,
      { ...getInactivityCheckJobConfig(), jobId: buildInactivityCheckJobId(workspaceId, checkDate) },
    );

    // Re-enqueue the next trigger (Rules §12.9 — recomputed each run so DST
    // transitions and newly-declared holidays are always reflected).
    await scheduleInactivityTriggerJob(queue, workspacesRepo, holidayRepo, workspaceId as WorkspaceId, logger);
  };
}

/** Factory returns the BullMQ processor for anomaly.inactivity.check. */
export function createInactivityCheckHandler(deps: InactivityWorkerDeps) {
  const { inactivityService, workspacesRepo, anomalyRepo, planResolver, logger } = deps;

  return async (job: Job<InactivityCheckJobData>): Promise<void> => {
    const { workspaceId, checkDate, correlationId } = job.data;
    const ctx = { workspaceId, checkDate, correlationId, attempt: job.attemptsMade };

    const ws = await workspacesRepo.findById(workspaceId as WorkspaceId);
    if (!ws || ws.deleted_at) {
      logger.info('anomaly.inactivity.check: workspace not found or deleted, skipping', ctx);
      return;
    }

    const plan = await planResolver.resolvePlan(workspaceId as WorkspaceId);
    if (getCapabilities(plan).anomalyDetection === 'none') {
      logger.info('anomaly.inactivity.check: anomaly detection not in plan, skipping', { ...ctx, plan });
      return;
    }

    const rules = await anomalyRepo.getRules(workspaceId as WorkspaceId);
    const inactivityDaysThreshold = rules?.inactivity_days ?? 2;

    logger.info('anomaly.inactivity.check: starting', { ...ctx, inactivityDaysThreshold });

    const results = await inactivityService.runForWorkspace(workspaceId as WorkspaceId, checkDate, {
      timezone:    ws.timezone,
      workingDays: ws.working_days,
      inactivityDaysThreshold,
    });

    const flaggedCount = results.filter((r) => r.flagged).length;
    logger.info('anomaly.inactivity.check: complete', {
      ...ctx, checkedCount: results.length, flaggedCount,
    });
  };
}
