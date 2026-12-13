/**
 * scheduled-exports.worker.ts — BullMQ repeatable job for Module 13.3.
 *
 * Job: exports.scheduled.run
 *   Queue:    exports
 *   Schedule: every 5 minutes (repeatable job registered at startup)
 *   Action:   find active scheduled_exports rows with next_run_at <= now,
 *             enqueue an export_jobs row for each via ExportsService.requestExport,
 *             then update last_run_at / last_run_status / next_run_at.
 *
 * Plan gate per row:
 *   If the workspace no longer has scheduledCsvExport capability, SKIP the run
 *   and advance next_run_at normally. Do NOT deactivate the row — re-upgrading
 *   the plan automatically resumes delivery ("hidden, not broken" — PRD §12.3).
 *   A SCHEDULED_EXPORT_SKIPPED_PLAN audit entry is written per-skip.
 *
 * Delivery model:
 *   The worker enqueues an export_jobs entry (same as on-demand Module 13.2).
 *   The existing Module 13.2 worker handles the actual CSV generation and
 *   object-storage upload, then fires EXPORT_READY / EXPORT_FAILED notifications
 *   to the requesting user.
 *   For scheduled delivery we additionally send SCHEDULED_EXPORT_DELIVERED to
 *   recipient_email (which may differ from the DevPulse user) via email.
 *   We subscribe to the export_jobs status transition by polling or event — the
 *   simplest v1 approach is: after enqueuing, register a BullMQ completion
 *   listener for that specific job that then sends the delivery notification.
 *
 * Idempotency (Rules §12.3):
 *   SELECT ... FOR UPDATE SKIP LOCKED in the SQL prevents double-processing
 *   across concurrent worker instances. next_run_at is always advanced after
 *   processing so the same row is not picked up again within the same window.
 *
 * Rules:
 *   §5.4.3 — no external I/O inside a transaction; findDue runs in a tx for
 *             SKIP LOCKED, but all external calls (export enqueue, notifications)
 *             happen outside the tx.
 *   §12.3  — handler is idempotent.
 *   §12.5  — propagates correlationId, logs start/end/outcome.
 */

import type { Job, Queue, QueueEvents }  from 'bullmq';
import type { DatabaseTransaction }      from '../../shared/db/types.js';
import type { WorkspaceId, UserId }      from '../../shared/types/branded.js';
import type { PlanResolver }             from '../../shared/billing/plan-limits.js';
import { AppError }                      from '../../shared/errors/codes.js';
import { getCapabilities }               from '../billing/plans.js';
import type { AuditRepository }          from '../audit/audit.repository.js';
import { AuditActionType }               from '../audit/types.js';
import type { ExportsService, ExportJobData } from '../exports/exports.service.js';
import { ExportScopeSchema }               from '../exports/exports.schemas.js';
import type { NotificationsService }     from '../notifications/notifications.service.js';
import { NotificationType }              from '../notifications/types.js';
import type {
  ScheduledExportsRepository,
  ScheduledExportRow,
  ScheduledExportId,
} from './scheduled-exports.repository.js';
import { computeNextRunAt }              from './scheduled-exports.service.js';

// ── Job data ──────────────────────────────────────────────────────────────────

export interface ScheduledExportRunJobData {
  correlationId?: string;
}

// ── Worker deps ───────────────────────────────────────────────────────────────

export interface ScheduledExportsWorkerDeps {
  scheduledExportsRepo:  ScheduledExportsRepository;
  auditRepo:             AuditRepository;
  exportsService:        ExportsService;
  notificationsService:  NotificationsService;
  planResolver:          PlanResolver;
  exportsQueue:          Queue<ExportJobData>;
  exportQueueEvents:     QueueEvents;
  withTransaction:       DatabaseTransaction;
  getWorkspaceTimezone:  (workspaceId: WorkspaceId) => Promise<string>;
  logger: {
    info:  (m: string, ctx?: object) => void;
    warn:  (m: string, ctx?: object) => void;
    error: (m: string, ctx?: object) => void;
  };
}

// ── Window helpers ────────────────────────────────────────────────────────────

/**
 * Computes the CSV date window to pass as scope for the underlying export_jobs row.
 * The scheduled export scope has no date range — the worker derives it at run time.
 *   weekly  → last 7 calendar days (yesterday back 6 days)
 *   monthly → last 30 calendar days
 */
function computeExportDateWindow(
  frequency: 'weekly' | 'monthly',
  now: Date,
): { fromDate: string; toDate: string } {
  const toDate   = new Date(now);
  toDate.setDate(toDate.getDate() - 1); // yesterday

  const fromDate = new Date(toDate);
  fromDate.setDate(fromDate.getDate() - (frequency === 'weekly' ? 6 : 29));

  const fmt = (d: Date) => d.toISOString().slice(0, 10); // YYYY-MM-DD
  return { fromDate: fmt(fromDate), toDate: fmt(toDate) };
}

// ── Single-row processor ──────────────────────────────────────────────────────

async function processSingleSchedule(
  schedule: ScheduledExportRow,
  deps:     ScheduledExportsWorkerDeps,
  now:      Date,
): Promise<'skipped_plan' | 'enqueued' | 'failed'> {
  const workspaceId = schedule.workspace_id as WorkspaceId;

  // ── 1. Plan gate check ────────────────────────────────────────────────────
  const plan = await deps.planResolver.resolvePlan(workspaceId);
  const caps = getCapabilities(plan);

  if (!caps.scheduledCsvExport) {
    deps.logger.info('scheduled_export.skip_plan', {
      scheduledExportId: schedule.id,
      workspaceId,
      plan,
    });

    // Write audit for the skip; advance next_run_at so it doesn't re-fire immediately
    const tz         = await deps.getWorkspaceTimezone(workspaceId);
    const nextRunAt  = computeNextRunAt(schedule.frequency, tz, now);

    await deps.withTransaction(async (tx) => {
      await deps.auditRepo.insert({
        workspaceId,
        actorUserId: null,
        actionType: AuditActionType.SCHEDULED_EXPORT_SKIPPED_PLAN,
        targetType: 'scheduled_export',
        targetId: schedule.id,
        priorState: null,
        newState: { reason: 'plan_downgraded', currentPlan: plan },
        metadata: {},
      }, tx);

      await deps.scheduledExportsRepo.updateRunResult(
        tx,
        schedule.id,
        now,
        'failed',   // plan-skip is recorded as 'failed' so admins notice
        nextRunAt,
      );
    });

    return 'skipped_plan';
  }

  // ── 2. Build the on-demand export scope ──────────────────────────────────
  const { fromDate, toDate } = computeExportDateWindow(schedule.frequency, now);

  // Merge the persisted scope filters (projectId, membershipId) with the
  // computed date window to form a full one-shot export scope.
  const onDemandScope = ExportScopeSchema.parse({
    ...schedule.scope,
    fromDate,
    toDate,
  });
  if (onDemandScope.kind !== schedule.kind) {
    throw new AppError('INTERNAL_ERROR', { reason: 'Scheduled export kind does not match its saved scope.' });
  }

  // ── 3. Enqueue export_jobs row via ExportsService ─────────────────────────
  let exportJobId: string;
  try {
    const result = await deps.exportsService.requestExport(
      workspaceId,
      // System-triggered exports attribute to the schedule creator; null if creator deleted
      (schedule.created_by_user_id ?? workspaceId) as UserId,
      onDemandScope,
    );
    exportJobId = result.exportJobId;
  } catch (err) {
    deps.logger.error('scheduled_export.enqueue_failed', {
      scheduledExportId: schedule.id,
      workspaceId,
      error: String(err),
    });

    const tz        = await deps.getWorkspaceTimezone(workspaceId);
    const nextRunAt = computeNextRunAt(schedule.frequency, tz, now);

    await deps.withTransaction(async (tx) => {
      await deps.scheduledExportsRepo.updateRunResult(tx, schedule.id, now, 'failed', nextRunAt);
    });

    // Notify the admin creator of the failure
    if (schedule.created_by_user_id) {
      try {
        await deps.notificationsService.enqueue({
          type:       NotificationType.SCHEDULED_EXPORT_FAILED,
          workspaceId,
          recipients: [{ userId: schedule.created_by_user_id as UserId }],
          payload:    {
            workspace_id:         workspaceId,
            scheduled_export_id:  schedule.id,
            kind:                 schedule.kind,
            error_summary:        String(err).slice(0, 500),
          },
        });
      } catch (notifErr) {
        deps.logger.warn('scheduled_export.notify_fail_error', { error: String(notifErr) });
      }
    }

    return 'failed';
  }

  // ── 4. Advance run state ──────────────────────────────────────────────────
  const tz        = await deps.getWorkspaceTimezone(workspaceId);
  const nextRunAt = computeNextRunAt(schedule.frequency, tz, now);

  await deps.withTransaction(async (tx) => {
    await deps.scheduledExportsRepo.updateRunResult(tx, schedule.id, now, 'success', nextRunAt);
  });

  // ── 5. Register completion listener on the export job ─────────────────────
  // When the underlying export_jobs worker completes (ready or failed), send
  // SCHEDULED_EXPORT_DELIVERED (or SCHEDULED_EXPORT_FAILED) to recipient_email.
  // We use a one-time BullMQ global completion listener keyed to the exportJobId.
  // This is fire-and-forget: failures here do not affect the schedule's run status.
  const recipientEmail    = schedule.recipient_email;
  const scheduledExportId = schedule.id;

  const onCompleted = async (event: { jobId: string; returnvalue: string }) => {
    if (event.jobId !== exportJobId) return;
    deps.exportQueueEvents.off('completed', onCompleted);
    deps.exportQueueEvents.off('failed', onFailed);
    try {
      const returnvalue = JSON.parse(event.returnvalue) as { downloadUrl?: string; expiresAt?: string };
      await deps.notificationsService.enqueueExternalEmail({
        type:         NotificationType.SCHEDULED_EXPORT_DELIVERED,
        workspaceId,
        toEmail:      recipientEmail,
        payload:      {
          workspace_id:         workspaceId,
          scheduled_export_id:  scheduledExportId,
          export_job_id:        exportJobId,
          kind:                 schedule.kind,
          download_url:         returnvalue.downloadUrl ?? '',
          expires_at:           returnvalue.expiresAt ?? '',
        },
      });
    } catch (err) {
      deps.logger.warn('scheduled_export.delivery_notif_failed', {
        scheduledExportId,
        exportJobId,
        error: String(err),
      });
    }
  };

  const onFailed = async (event: { jobId: string; failedReason: string }) => {
    if (event.jobId !== exportJobId) return;
    deps.exportQueueEvents.off('completed', onCompleted);
    deps.exportQueueEvents.off('failed', onFailed);
    if (!schedule.created_by_user_id) return;
    try {
      await deps.notificationsService.enqueue({
        type:       NotificationType.SCHEDULED_EXPORT_FAILED,
        workspaceId,
        recipients: [{ userId: schedule.created_by_user_id as UserId }],
        payload:    {
          workspace_id:         workspaceId,
          scheduled_export_id:  scheduledExportId,
          kind:                 schedule.kind,
          error_summary:        event.failedReason.slice(0, 500),
        },
      });
    } catch (err) {
      deps.logger.warn('scheduled_export.failure_notif_failed', { error: String(err) });
    }
  };

  deps.exportQueueEvents.on('completed', onCompleted);
  deps.exportQueueEvents.on('failed', onFailed);

  return 'enqueued';
}

// ── Main handler ──────────────────────────────────────────────────────────────

/**
 * exports.scheduled.run — processes all due scheduled exports.
 *
 * Runs every 5 minutes as a BullMQ repeatable job.
 * Processes up to 50 due rows per tick (SQL LIMIT + SKIP LOCKED).
 * Each row is processed independently; failure on one does not block others.
 */
export async function handleScheduledExportRun(
  job:  Job<ScheduledExportRunJobData>,
  deps: ScheduledExportsWorkerDeps,
): Promise<void> {
  const now = new Date();
  deps.logger.info('exports.scheduled.run.start', { jobId: job.id, now: now.toISOString() });

  // Use a transaction for the SELECT FOR UPDATE SKIP LOCKED
  let dueSched: ScheduledExportRow[];
  try {
    dueSched = await deps.withTransaction((tx) =>
      deps.scheduledExportsRepo.findDue(tx, now),
    );
  } catch (err) {
    deps.logger.error('exports.scheduled.run.find_due_failed', { error: String(err) });
    throw err; // let BullMQ retry
  }

  deps.logger.info('exports.scheduled.run.found', { count: dueSched.length });

  let enqueued    = 0;
  let skippedPlan = 0;
  let failed      = 0;

  for (const schedule of dueSched) {
    try {
      const outcome = await processSingleSchedule(schedule, deps, now);
      if (outcome === 'enqueued')     enqueued++;
      else if (outcome === 'skipped_plan') skippedPlan++;
      else                            failed++;
    } catch (err) {
      failed++;
      deps.logger.error('exports.scheduled.run.row_error', {
        scheduledExportId: schedule.id,
        workspaceId:       schedule.workspace_id,
        error:             String(err),
      });
    }
  }

  deps.logger.info('exports.scheduled.run.done', { enqueued, skippedPlan, failed });
}
