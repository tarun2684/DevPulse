/**
 * project-anomaly.worker.ts — BullMQ jobs for Module 8.4 Project Anomalies.
 *
 * Two job types, mirroring the anomaly.inactivity.trigger / .check split
 * (inactivity.worker.ts, Module 8.1) and reports.daily.trigger / .generate
 * (reports.worker.ts):
 *
 *   anomaly.project_scan.trigger — one self-rescheduling delayed job per
 *     workspace. Fires 1 hour AFTER the workspace's `daily_report_time` in
 *     its IANA timezone (Rules §12.9) — same ordering margin as 8.1, so
 *     Module 3's project_aggregates / commits data for "yesterday" is
 *     guaranteed available. Recomputes its own next fire time every run
 *     via computeNextReportAt() (offset by 1 hour) so DST transitions and
 *     newly-declared holidays are always reflected — NOT a fixed
 *     `repeat.every`/cron schedule.
 *
 *   anomaly.project_scan.check — runs ProjectAnomalyService for one
 *     (workspace, checkDate). Idempotent at the DB level via the
 *     anomalies_open_dedup_uidx partial unique index (migration 0049,
 *     Rules §5.2.5/§12.3) — a replayed job re-upserts the same open
 *     anomaly row rather than creating a duplicate. Default retry: 3
 *     attempts, exponential backoff (Rules §12.7).
 */

import type { Job, Queue } from 'bullmq';
import { DateTime } from 'luxon';
import type { ProjectAnomalyService } from './project-anomaly.service.js';
import { computeNextReportAt } from '../../shared/utils/schedule.js';
import type { WorkspacesRepository } from '../workspaces/workspaces.repository.js';
import type { HolidayCalendarRepository } from '../report-schedule/holiday-calendar.repository.js';
import type { WorkspaceId } from '../../shared/types/branded.js';
import type { PlanResolver } from '../../shared/billing/plan-limits.js';
import { getCapabilities } from '../billing/plans.js';

export interface ProjectScanTriggerJobData {
  workspaceId: string;
  correlationId?: string;
}

export interface ProjectScanCheckJobData {
  workspaceId: string;
  /** Workspace-local calendar date being checked ('YYYY-MM-DD') — normally yesterday relative to the trigger's local fire time. */
  checkDate: string;
  correlationId?: string;
}

export interface ProjectAnomalyWorkerDeps {
  projectAnomalyService: ProjectAnomalyService;
  workspacesRepo:         WorkspacesRepository;
  holidayRepo:            HolidayCalendarRepository;
  planResolver:           PlanResolver;
  queue: Queue<ProjectScanTriggerJobData | ProjectScanCheckJobData>;
  logger: {
    info:  (m: string, ctx?: object) => void;
    warn:  (m: string, ctx?: object) => void;
    error: (m: string, ctx?: object) => void;
  };
}

const TRIGGER_OFFSET_MINUTES = 60; // fire 1 hour after daily_report_time — same margin as 8.1

/** BullMQ job config for anomaly.project_scan.check — 3 attempts, exponential backoff (Rules §12.7). */
export function getProjectScanCheckJobConfig() {
  return {
    attempts: 3,
    backoff: { type: 'exponential', delay: 5_000 },
    removeOnComplete: { count: 200 },
    removeOnFail:     { count: 100 },
  };
}

/** BullMQ job config for anomaly.project_scan.trigger — single delayed run, re-enqueued on completion. */
export function getProjectScanTriggerJobConfig(delayMs: number) {
  return {
    delay: delayMs,
    attempts: 3,
    backoff: { type: 'exponential', delay: 10_000 },
    removeOnComplete: { count: 50 },
    removeOnFail:     { count: 50 },
  };
}

/** Deterministic jobId for the per-workspace trigger — collapses duplicate (re)schedules (Rules §12.8). */
export function projectScanTriggerJobId(workspaceId: string): string {
  return `anomaly.project_scan.trigger:${workspaceId}`;
}

/**
 * Deterministic jobId for a (workspace, checkDate) check run — collapses
 * duplicate dispatches within the same workspace-day (Rules §12.8).
 *
 * @example
 * buildProjectScanCheckJobId('ws-uuid', '2026-06-19')
 * // 'anomaly.project_scan.check:ws-uuid:2026-06-19'
 */
export function buildProjectScanCheckJobId(workspaceId: string, checkDate: string): string {
  return `anomaly.project_scan.check:${workspaceId}:${checkDate}`;
}

/**
 * Computes the next trigger time — the next valid computeNextReportAt()
 * result plus TRIGGER_OFFSET_MINUTES, identical approach to 8.1's
 * computeNextInactivityTriggerAt (Rules §12.9 — no hardcoded UTC offsets;
 * the offset is a relative minute delta applied to an already-localized
 * DateTime).
 *
 * @example
 * const nextAt = computeNextProjectScanTriggerAt({
 *   timezone: 'Asia/Calcutta', dailyReportTime: '09:00',
 *   workingDays: [1,2,3,4,5], holidayDates: [],
 * });
 */
export function computeNextProjectScanTriggerAt(config: {
  timezone: string; dailyReportTime: string; workingDays: number[]; holidayDates: string[];
}): DateTime | null {
  const reportAt = computeNextReportAt(config);
  if (!reportAt) return null;
  return reportAt.plus({ minutes: TRIGGER_OFFSET_MINUTES });
}

/**
 * Registers (or re-registers) the anomaly.project_scan.trigger job for a
 * workspace. Idempotent — removes any existing delayed job under the same
 * deterministic jobId before adding the new one (Rules §12.8).
 *
 * @example
 * await scheduleProjectScanTriggerJob(queue, workspacesRepo, holidayRepo, wsId);
 */
export async function scheduleProjectScanTriggerJob(
  queue:          Queue<ProjectScanTriggerJobData | ProjectScanCheckJobData>,
  workspacesRepo: WorkspacesRepository,
  holidayRepo:    HolidayCalendarRepository,
  workspaceId:    WorkspaceId,
  logger?: { warn: (m: string, ctx?: object) => void },
): Promise<void> {
  const ws = await workspacesRepo.findById(workspaceId);
  if (!ws || ws.deleted_at) return;

  const holidayDates = await holidayRepo.listDatesForWorkspace(workspaceId);
  const nextAt = computeNextProjectScanTriggerAt({
    timezone:        ws.timezone,
    dailyReportTime: ws.daily_report_time.slice(0, 5),
    workingDays:     ws.working_days,
    holidayDates,
  });

  const jobId = projectScanTriggerJobId(workspaceId);
  await queue.remove(jobId).catch(() => undefined);

  if (!nextAt) {
    logger?.warn('anomaly.project_scan.trigger: no valid trigger day found within 14 days', { workspaceId });
    return;
  }

  const delayMs = Math.max(0, nextAt.toMillis() - Date.now());
  await queue.add(
    'anomaly.project_scan.trigger',
    { workspaceId },
    { ...getProjectScanTriggerJobConfig(delayMs), jobId },
  );
}

/** Factory returns the BullMQ processor for anomaly.project_scan.trigger. */
export function createProjectScanTriggerHandler(deps: ProjectAnomalyWorkerDeps) {
  const { workspacesRepo, holidayRepo, queue, logger } = deps;

  return async (job: Job<ProjectScanTriggerJobData>): Promise<void> => {
    const { workspaceId, correlationId } = job.data;
    const ctx = { workspaceId, correlationId, attempt: job.attemptsMade };

    const ws = await workspacesRepo.findById(workspaceId as WorkspaceId);
    if (!ws || ws.deleted_at) {
      logger.info('anomaly.project_scan.trigger: workspace not found or deleted, not rescheduling', ctx);
      return;
    }

    // "Yesterday" in workspace-local time — same ordering rationale as 8.1.
    const checkDate = DateTime.now().setZone(ws.timezone).minus({ days: 1 }).toFormat('yyyy-MM-dd');

    logger.info('anomaly.project_scan.trigger: firing', { ...ctx, checkDate });

    await queue.add(
      'anomaly.project_scan.check',
      { workspaceId, checkDate, correlationId } satisfies ProjectScanCheckJobData,
      { ...getProjectScanCheckJobConfig(), jobId: buildProjectScanCheckJobId(workspaceId, checkDate) },
    );

    // Re-enqueue the next trigger (Rules §12.9 — recomputed each run).
    await scheduleProjectScanTriggerJob(queue, workspacesRepo, holidayRepo, workspaceId as WorkspaceId, logger);
  };
}

/** Factory returns the BullMQ processor for anomaly.project_scan.check. */
export function createProjectScanCheckHandler(deps: ProjectAnomalyWorkerDeps) {
  const { projectAnomalyService, workspacesRepo, planResolver, logger } = deps;

  return async (job: Job<ProjectScanCheckJobData>): Promise<void> => {
    const { workspaceId, checkDate, correlationId } = job.data;
    const ctx = { workspaceId, checkDate, correlationId, attempt: job.attemptsMade };

    const ws = await workspacesRepo.findById(workspaceId as WorkspaceId);
    if (!ws || ws.deleted_at) {
      logger.info('anomaly.project_scan.check: workspace not found or deleted, skipping', ctx);
      return;
    }

    const plan = await planResolver.resolvePlan(workspaceId as WorkspaceId);
    if (getCapabilities(plan).anomalyDetection === 'none') {
      logger.info('anomaly.project_scan.check: anomaly detection not in plan, skipping', { ...ctx, plan });
      return;
    }

    logger.info('anomaly.project_scan.check: starting', ctx);

    const results = await projectAnomalyService.runForWorkspace(workspaceId as WorkspaceId, checkDate, {
      timezone:    ws.timezone,
      workingDays: ws.working_days,
    });

    const flaggedCount = results.filter(
      (r) => r.inactivityFlagged || r.concentrationFlagged || r.contributorDropFlagged,
    ).length;

    logger.info('anomaly.project_scan.check: complete', {
      ...ctx, checkedCount: results.length, flaggedCount,
    });
  };
}
