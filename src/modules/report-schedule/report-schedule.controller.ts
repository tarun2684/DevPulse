/**
 * Report schedule controller — route handlers for PRD Module 1.9.
 *
 * Route map (all under /api/v1):
 *   GET    /workspaces/:wsId/report-schedule           getSchedule        (admin/manager)
 *   PATCH  /workspaces/:wsId/report-schedule           updateSchedule     (admin)
 *   POST   /workspaces/:wsId/holidays                  addHoliday         (admin)
 *   GET    /workspaces/:wsId/holidays                  listHolidays       (admin)
 *   DELETE /holidays/:holidayId                        deleteHoliday      (admin)
 *   POST   /memberships/:membershipId/leave            addLeave           (admin or own developer)
 *   GET    /memberships/:membershipId/leave            listLeaveForMember (admin or own developer)
 *   GET    /workspaces/:wsId/leave                     listLeaveForWs     (admin/manager)
 *   DELETE /leave/:leaveId                             deleteLeave        (admin or own developer)
 *
 * No ConsentGuard — report schedule config and leave entries are
 * administrative data, not individual developer metrics.
 *
 * Leave ownership enforcement:
 *   - Admin: any member's leave
 *   - Developer: their own leave only (controller checks membership ownership)
 */

import { z }                             from 'zod';
import { AppError, buildErrorEnvelope }  from '../../shared/errors/codes.js';
import type { Request, Response }        from '../http/types.js';
import type { ReportScheduleService }    from './report-schedule.service.js';
import type { HolidayId }               from './holiday-calendar.repository.js';
import type { LeaveEntryId }            from './leave-entries.repository.js';
import type { WorkspaceId, UserId, MembershipId } from '../../shared/types/branded.js';
import {
  UpdateReportScheduleBodySchema,
  CreateHolidayBodySchema,
  CreateLeaveEntryBodySchema,
  ListHolidaysQuerySchema,
  ListLeaveQuerySchema,
} from './report-schedule.schemas.js';

const WorkspaceIdParam   = z.object({ workspaceId:   z.string().uuid() });
const HolidayIdParam     = z.object({ holidayId:     z.string().uuid() });
const MembershipIdParam  = z.object({ membershipId:  z.string().uuid() });
const LeaveIdParam       = z.object({ leaveId:       z.string().uuid() });

// ---------------------------------------------------------------------------
// Report schedule settings
// ---------------------------------------------------------------------------

/**
 * @openapi GET /api/v1/workspaces/{workspaceId}/report-schedule
 * Returns the workspace report schedule config plus the next computed report
 * time (timezone-aware) and total holiday count.
 *
 * @example response
 * {
 *   "workspace_id": "ws-uuid",
 *   "timezone": "Asia/Calcutta",
 *   "daily_report_time": "09:00",
 *   "report_channels": ["email", "in_app"],
 *   "working_days": [1, 2, 3, 4, 5],
 *   "weekly_digest_day": 5,
 *   "weekend_skip": true,
 *   "next_report_at": "2026-06-08T03:30:00.000Z",
 *   "holidays_count": 3
 * }
 */
export async function getSchedule(req: Request, res: Response, service: ReportScheduleService): Promise<void> {
  const { workspaceId } = WorkspaceIdParam.parse(req.params);
  const result = await service.getSchedule(workspaceId as WorkspaceId);
  res.status(200).json(result);
}

/**
 * @openapi PATCH /api/v1/workspaces/{workspaceId}/report-schedule
 * Updates report schedule settings.  All fields optional.
 *
 * @example change delivery time only
 * { "daily_report_time": "08:30" }
 *
 * @example full update
 * {
 *   "daily_report_time": "09:00",
 *   "report_channels": ["email"],
 *   "working_days": [1, 2, 3, 4, 5],
 *   "weekly_digest_day": 5,
 *   "weekend_skip": true
 * }
 */
export async function updateSchedule(req: Request, res: Response, service: ReportScheduleService): Promise<void> {
  const { workspaceId } = WorkspaceIdParam.parse(req.params);
  const body            = UpdateReportScheduleBodySchema.parse(req.body);
  const actorUserId     = req.user.userId as UserId;

  const result = await service.updateSchedule(workspaceId as WorkspaceId, actorUserId, body);
  res.status(200).json(result);
}

// ---------------------------------------------------------------------------
// Holiday calendar
// ---------------------------------------------------------------------------

/**
 * @openapi POST /api/v1/workspaces/{workspaceId}/holidays
 * Adds a non-working date to the workspace holiday calendar.
 * Returns 409 HOLIDAY_ALREADY_EXISTS when the date is already declared.
 *
 * @example
 * { "date": "2026-10-02", "reason": "Gandhi Jayanti" }
 */
export async function addHoliday(req: Request, res: Response, service: ReportScheduleService): Promise<void> {
  const { workspaceId } = WorkspaceIdParam.parse(req.params);
  const body            = CreateHolidayBodySchema.parse(req.body);
  const actorUserId     = req.user.userId as UserId;

  const result = await service.addHoliday(workspaceId as WorkspaceId, actorUserId, body);
  res.status(201).json(result);
}

/**
 * @openapi GET /api/v1/workspaces/{workspaceId}/holidays
 * Lists holidays, optionally filtered by year and/or month.
 *
 * @example all holidays
 * GET /api/v1/workspaces/ws-uuid/holidays
 *
 * @example holidays in October 2026
 * GET /api/v1/workspaces/ws-uuid/holidays?year=2026&month=10
 */
export async function listHolidays(req: Request, res: Response, service: ReportScheduleService): Promise<void> {
  const { workspaceId } = WorkspaceIdParam.parse(req.params);
  const query           = ListHolidaysQuerySchema.parse(req.query);

  const items = await service.listHolidays(workspaceId as WorkspaceId, query);
  res.status(200).json({ items });
}

/**
 * @openapi DELETE /api/v1/holidays/{holidayId}
 * Removes a holiday declaration.  Returns 204 on success.
 */
export async function deleteHoliday(req: Request, res: Response, service: ReportScheduleService): Promise<void> {
  const { holidayId } = HolidayIdParam.parse(req.params);
  const workspaceId   = req.activeMembership.workspaceId as WorkspaceId;
  const actorUserId   = req.user.userId as UserId;

  await service.deleteHoliday(holidayId as HolidayId, workspaceId, actorUserId);
  res.status(204).end();
}

// ---------------------------------------------------------------------------
// Leave entries
// ---------------------------------------------------------------------------

/**
 * @openapi POST /api/v1/memberships/{membershipId}/leave
 * Logs a leave period for a member.
 * Admins may log on behalf of any member.
 * Developers may only log their own leave (enforced by ownership check).
 *
 * @example single-day leave
 * { "start_date": "2026-06-10", "end_date": "2026-06-10", "reason": "Doctor" }
 *
 * @example multi-day leave
 * { "start_date": "2026-08-01", "end_date": "2026-08-14", "reason": "Annual leave" }
 */
export async function addLeave(req: Request, res: Response, service: ReportScheduleService): Promise<void> {
  const { membershipId } = MembershipIdParam.parse(req.params);
  const workspaceId      = req.activeMembership.workspaceId as WorkspaceId;
  const actorUserId      = req.user.userId as UserId;
  const body             = CreateLeaveEntryBodySchema.parse(req.body);

  // Ownership check: developer may only log their own leave
  if (req.activeMembership.role === 'developer' && req.activeMembership.membershipId !== membershipId) {
    throw new AppError('FORBIDDEN_ROLE', { reason: 'Developers may only manage their own leave entries.' });
  }

  const result = await service.addLeave(membershipId as MembershipId, workspaceId, actorUserId, body);
  res.status(201).json(result);
}

/**
 * @openapi GET /api/v1/memberships/{membershipId}/leave
 * Lists leave entries for a specific member.
 * Admins see all; developers see only their own.
 */
export async function listLeaveForMember(req: Request, res: Response, service: ReportScheduleService): Promise<void> {
  const { membershipId } = MembershipIdParam.parse(req.params);
  const workspaceId      = req.activeMembership.workspaceId as WorkspaceId;

  if (req.activeMembership.role === 'developer' && req.activeMembership.membershipId !== membershipId) {
    throw new AppError('FORBIDDEN_ROLE', { reason: 'Developers may only view their own leave entries.' });
  }

  const items = await service.listLeaveForMembership(membershipId as MembershipId, workspaceId);
  res.status(200).json({ items });
}

/**
 * @openapi GET /api/v1/workspaces/{workspaceId}/leave
 * Lists all leave entries for the workspace.  Admin and manager only.
 * Optionally filtered to a date range that overlaps with the leave periods.
 */
export async function listLeaveForWorkspace(req: Request, res: Response, service: ReportScheduleService): Promise<void> {
  const { workspaceId } = WorkspaceIdParam.parse(req.params);
  const query           = ListLeaveQuerySchema.parse(req.query);

  const items = await service.listLeaveForWorkspace(workspaceId as WorkspaceId, query);
  res.status(200).json({ items });
}

/**
 * @openapi DELETE /api/v1/leave/{leaveId}
 * Removes a leave entry.  Admins may delete any; developers only their own.
 */
export async function deleteLeave(req: Request, res: Response, service: ReportScheduleService): Promise<void> {
  const { leaveId }  = LeaveIdParam.parse(req.params);
  const workspaceId  = req.activeMembership.workspaceId as WorkspaceId;
  const actorUserId  = req.user.userId as UserId;

  // Fetch to verify ownership before deletion
  const entry = await service['leaveRepo'].findById(leaveId as LeaveEntryId, workspaceId);
  if (!entry) throw new AppError('LEAVE_ENTRY_NOT_FOUND');

  if (req.activeMembership.role === 'developer' &&
      req.activeMembership.membershipId !== (entry.membership_id as string)) {
    throw new AppError('FORBIDDEN_ROLE', { reason: 'Developers may only delete their own leave entries.' });
  }

  await service.deleteLeave(leaveId as LeaveEntryId, workspaceId, actorUserId);
  res.status(204).end();
}

// ---------------------------------------------------------------------------
// Error handler
// ---------------------------------------------------------------------------

export function reportScheduleErrorHandler(err: unknown, req: Request, res: Response): void {
  const cid = (req.headers?.['x-correlation-id'] as string) ?? 'unknown';
  if (err instanceof AppError) { res.status(err.status).json(buildErrorEnvelope(err, cid)); return; }
  if (err instanceof z.ZodError) { res.status(400).json(buildErrorEnvelope(new AppError('VALIDATION_ERROR', { issues: err.issues }), cid)); return; }
  res.status(500).json(buildErrorEnvelope(new AppError('INTERNAL_ERROR'), cid));
}
