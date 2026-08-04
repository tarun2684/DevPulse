/**
 * admin-reports.controller.ts — Admin-only report management API.
 *
 * Route map (all under /api/v1):
 *   POST   /workspaces/:workspaceId/admin/reports/regenerate  regenerateReports
 *   DELETE /workspaces/:workspaceId/reports/:reportId          deleteReport
 *
 * All handlers are admin-only (Rules §8 RBAC).
 *
 * Daily regenerate: re-creates `reports`/`report_runs` rows in 'pending'
 * status for one date or an inclusive date range (max 31 days) and enqueues
 * a reports.daily.generate job per date.
 *
 * Weekly regenerate: re-creates the weekly digest rows for one week_start
 * (Monday) and enqueues a reports.weekly.generate job.
 *
 * Delete (soft): sets status='deleted' so the report is hidden from list /
 * detail endpoints. Used for privacy incidents. Writes audit_log in the same
 * transaction (Rules §4.7.1).
 *
 * Generation is idempotent in both cases (Rules §5.2.5).
 */

import { z }                          from 'zod';
import type { Queue }                 from 'bullmq';
import { AppError }                   from '../../shared/errors/codes.js';
import type { Request, Response }     from '../http/types.js';
import type { ReportsService }        from './reports.service.js';
import type { WeeklyDigestService }   from './weekly-digest.service.js';
import {
  RegenerateReportsBodySchema,
} from './reports.schemas.js';
import type { RegenerateReportsResponse, DeleteReportResponse } from './reports.schemas.js';
import {
  buildReportGenerateJobId,
  getReportGenerateJobConfig,
  type ReportGenerateJobData,
  type ReportTriggerJobData,
} from './reports.worker.js';
import {
  buildWeeklyGenerateJobId,
  getWeeklyGenerateJobConfig,
  resolveDigestDate,
  type WeeklyGenerateJobData,
  type WeeklyTriggerJobData,
} from './weekly-digest.worker.js';
import type { WorkspacesRepository }  from '../workspaces/workspaces.repository.js';
import type { WorkspaceId, UserId } from '../../shared/types/branded.js';

const WorkspaceIdParam = z.object({ workspaceId: z.string().uuid() });

const MAX_RANGE_DAYS = 31;

/** Returns inclusive list of 'YYYY-MM-DD' dates from `from` to `to`. */
function dateRange(from: string, to: string): string[] {
  const dates: string[] = [];
  let cursor = new Date(`${from}T00:00:00Z`);
  const end = new Date(`${to}T00:00:00Z`);
  while (cursor <= end) {
    dates.push(cursor.toISOString().slice(0, 10));
    cursor = new Date(cursor.getTime() + 24 * 60 * 60 * 1000);
  }
  return dates;
}

/**
 * @openapi POST /api/v1/workspaces/{workspaceId}/admin/reports/regenerate
 *
 * Admin-only. Regenerates the daily (or weekly) report for a single day or
 * an inclusive date range (max 31 days). Resets the matching `reports` /
 * `report_runs` rows to 'pending' and enqueues a reports.daily.generate job
 * for each date — generation is idempotent, so this is safe to call even if
 * a 'delivered' report already exists for the date.
 *
 * @example request — single day
 * POST /api/v1/workspaces/ws-uuid/admin/reports/regenerate
 * { "type": "daily", "date": "2026-06-12" }
 *
 * @example request — date range
 * POST /api/v1/workspaces/ws-uuid/admin/reports/regenerate
 * { "type": "daily", "from": "2026-06-01", "to": "2026-06-07" }
 *
 * @example response 200
 * {
 *   "workspaceId": "ws-uuid",
 *   "queued": [
 *     { "periodDate": "2026-06-12", "reportId": "8f14e2a1-2b3c-4d5e-9f0a-1b2c3d4e5f6a", "status": "pending" }
 *   ]
 * }
 *
 * @example response 403 FORBIDDEN_ROLE
 * { "error": { "code": "FORBIDDEN_ROLE", "message": "Your role does not permit this action.", "details": {}, "correlationId": "..." } }
 *
 * @example response 400 REPORT_DATE_RANGE_INVALID
 * { "error": { "code": "REPORT_DATE_RANGE_INVALID", "message": "Invalid report date range. `to` must be on or after `from`, and the range must not exceed 31 days.", "details": {}, "correlationId": "..." } }
 *
 * PRD §5.5 redirect: if a requested `date` is a weekend day whose activity
 * was rolled into the following Monday's report (weekend_skip with
 * activity), the returned `queued` entry's `periodDate` is that Monday, not
 * the requested date — regenerating the weekend day alone would create a
 * duplicate report and double-count commits already covered by Monday's
 * `coveredDates`. If a date range includes both the weekend day and its
 * Monday, only one `queued` entry (for Monday) is returned.
 */
export async function regenerateReports(
  req:            Request,
  res:            Response,
  service:        ReportsService,
  weeklyService:  WeeklyDigestService,
  workspacesRepo: WorkspacesRepository,
  queue:          Queue<ReportTriggerJobData | ReportGenerateJobData | WeeklyTriggerJobData | WeeklyGenerateJobData>,
): Promise<void> {
  if (req.activeMembership.role !== 'admin') {
    throw new AppError('FORBIDDEN_ROLE', { reason: 'Only admins may regenerate reports.' });
  }

  const { workspaceId } = WorkspaceIdParam.parse(req.params);
  const body = RegenerateReportsBodySchema.parse(req.body);

  // ── Weekly branch ───────────────────────────────────────────────────────
  if (body.type === 'weekly') {
    const { week_start } = body;

    // Resolve digest date from the workspace's weekly_digest_day setting.
    const ws = await workspacesRepo.findById(workspaceId as WorkspaceId);
    if (!ws) throw new AppError('WORKSPACE_NOT_FOUND', {});
    const digestDate = resolveDigestDate(week_start, ws.weekly_digest_day);

    const row = await weeklyService.queueRegenerateWeekly(
      workspaceId as WorkspaceId,
      week_start,
    );

    await queue.add(
      'reports.weekly.generate',
      { workspaceId, weekStart: week_start, digestDate } satisfies WeeklyGenerateJobData,
      {
        ...getWeeklyGenerateJobConfig(),
        jobId: buildWeeklyGenerateJobId(workspaceId, week_start),
      },
    );

    const response: RegenerateReportsResponse = {
      workspaceId,
      queued: [{ periodDate: week_start, reportId: row.id as string, status: row.status }],
    };
    res.status(200).json(response);
    return;
  }

  // ── Daily branch ────────────────────────────────────────────────────────
  const dates = body.date ? [body.date] : dateRange(body.from!, body.to!);

  if (dates.length > MAX_RANGE_DAYS) {
    throw new AppError('REPORT_DATE_RANGE_INVALID', { maxDays: MAX_RANGE_DAYS, requestedDays: dates.length });
  }

  const queued: RegenerateReportsResponse['queued'] = [];
  const queuedDates = new Set<string>();

  for (const periodDate of dates) {
    const row = await service.queueRegenerate(workspaceId as WorkspaceId, body.type, periodDate);

    // PRD §5.5: a held weekend date redirects to the Monday report that
    // absorbed it (row.period_date !== periodDate in that case). Avoid
    // enqueuing/listing the same Monday generate job twice if both its
    // Saturday and Sunday were requested in the same range.
    if (queuedDates.has(row.period_date)) continue;
    queuedDates.add(row.period_date);

    await queue.add(
      'reports.daily.generate',
      { workspaceId, periodDate: row.period_date } satisfies ReportGenerateJobData,
      {
        ...getReportGenerateJobConfig(),
        jobId: buildReportGenerateJobId(workspaceId, row.period_date),
      },
    );

    queued.push({ periodDate: row.period_date, reportId: row.id as string, status: row.status });
  }

  const response: RegenerateReportsResponse = { workspaceId, queued };
  res.status(200).json(response);
}

const ReportIdParam = z.object({ workspaceId: z.string().uuid(), reportId: z.string().uuid() });

/**
 * @openapi DELETE /api/v1/workspaces/{workspaceId}/reports/{reportId}
 *
 * Admin-only. Soft-deletes a report: sets status='deleted', records
 * deleted_at and the acting admin's user ID. The report row is NOT physically
 * removed — the audit trail is preserved (PRD §13.1 privacy incident use).
 * artifact_url is retained in the DB but the report is inaccessible via
 * GET /reports/:id after deletion (returns 404).
 *
 * Writes a `report.deleted` entry to the audit_log in the same transaction
 * (PRD §11.8, Rules §4.7.1).
 *
 * Idempotency: deleting an already-deleted report returns 404 (the SQL
 * WHERE status != 'deleted' guard returns 0 rows, which the service maps to
 * REPORT_NOT_FOUND). This is intentional — callers that need to verify
 * deletion can check the audit log.
 *
 * @example request
 * DELETE /api/v1/workspaces/ws-uuid/reports/8f14e2a1-2b3c-4d5e-9f0a-1b2c3d4e5f6a
 *
 * @example response 200
 * {
 *   "id": "8f14e2a1-2b3c-4d5e-9f0a-1b2c3d4e5f6a",
 *   "workspaceId": "ws-uuid",
 *   "type": "daily",
 *   "periodDate": "2026-06-13",
 *   "status": "deleted",
 *   "deletedAt": "2026-07-10T09:15:00.000Z"
 * }
 *
 * @example response 404 REPORT_NOT_FOUND
 * { "error": { "code": "REPORT_NOT_FOUND", "message": "Report not found.", "details": {}, "correlationId": "..." } }
 *
 * @example response 403 FORBIDDEN_ROLE
 * { "error": { "code": "FORBIDDEN_ROLE", "message": "Your role does not permit this action.", "details": {}, "correlationId": "..." } }
 */
export async function deleteReport(
  req:     Request,
  res:     Response,
  service: ReportsService,
): Promise<void> {
  if (req.activeMembership.role !== 'admin') {
    throw new AppError('FORBIDDEN_ROLE', { reason: 'Only admins may delete reports.' });
  }

  const { workspaceId, reportId } = ReportIdParam.parse(req.params);
  const actorUserId = req.activeMembership.user_id as UserId;

  const result: DeleteReportResponse = await service.deleteReport(
    workspaceId as WorkspaceId,
    reportId    as Parameters<typeof service.deleteReport>[1],
    actorUserId,
  );

  res.status(200).json(result);
}
