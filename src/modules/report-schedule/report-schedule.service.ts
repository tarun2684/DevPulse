/**
 * ReportScheduleService — manages report schedule, holiday calendar, and leave entries.
 *
 * Rules enforced:
 * §4.7.1   Every mutating operation writes audit_log in the same transaction.
 * §12.9    All date/time operations use workspace IANA timezone via luxon.
 * No ConsentGuard — schedule config and leave entries are administrative data.
 *
 * Leave access control:
 *   Admin   → can create/view/delete any member's leave entries
 *   Manager → can view all leave entries (for planning)
 *   Developer → can only create/view/delete their own leave entries
 *   Enforcement is applied in the controller (RBAC check + ownership check).
 */

import type { Queue }                        from 'bullmq';
import { AppError }                          from '../../shared/errors/codes.js';
import { computeNextReportAt }               from '../../shared/utils/schedule.js';
import type { DatabaseTransaction }          from '../../shared/db/types.js';
import type { WorkspaceId, UserId, MembershipId } from '../../shared/types/branded.js';
import type { WorkspacesRepository }         from '../workspaces/workspaces.repository.js';
import type { HolidayCalendarRepository, HolidayId } from './holiday-calendar.repository.js';
import type { LeaveEntriesRepository, LeaveEntryId }  from './leave-entries.repository.js';
import type { AuditRepository }              from '../audit/audit.repository.js';
import {
  scheduleDailyReportTriggerJob,
  type ReportTriggerJobData,
  type ReportGenerateJobData,
} from '../reports/reports.worker.js';
import type {
  UpdateReportScheduleBody,
  CreateHolidayBody,
  CreateLeaveEntryBody,
  ReportScheduleResponse,
  HolidayResponse,
  LeaveEntryResponse,
  ListHolidaysQuerySchema,
  ListLeaveQuerySchema,
} from './report-schedule.schemas.js';
import type { z } from 'zod';

export class ReportScheduleService {
  constructor(
    private readonly workspacesRepo:  WorkspacesRepository,
    private readonly holidayRepo:     HolidayCalendarRepository,
    private readonly leaveRepo:       LeaveEntriesRepository,
    private readonly auditRepo:       AuditRepository,
    private readonly withTx:          DatabaseTransaction,
    private readonly reportsQueue:    Queue<ReportTriggerJobData | ReportGenerateJobData>,
  ) {}

  // ──────────────────────────────────────────────────────────────────────────
  // Report schedule settings
  // ──────────────────────────────────────────────────────────────────────────

  /**
   * Returns the current report schedule configuration for a workspace,
   * augmented with the next computed report trigger time and holiday count.
   *
   * Rules §12.9: next_report_at is derived using the workspace IANA timezone.
   */
  async getSchedule(workspaceId: WorkspaceId): Promise<ReportScheduleResponse> {
    const ws = await this.workspacesRepo.findById(workspaceId);
    if (!ws || ws.deleted_at) throw new AppError('WORKSPACE_NOT_FOUND');

    const [holidayDates, holidaysCount] = await Promise.all([
      this.holidayRepo.listDatesForWorkspace(workspaceId),
      this.holidayRepo.countForWorkspace(workspaceId),
    ]);

    const nextReportAt = computeNextReportAt({
      timezone:        ws.timezone,
      dailyReportTime: this.#formatTime(ws.daily_report_time),
      workingDays:     ws.working_days,
      holidayDates,
    });

    return {
      workspace_id:      workspaceId as string,
      timezone:          ws.timezone,
      daily_report_time: this.#formatTime(ws.daily_report_time),
      report_channels:   ws.report_channels as ('email' | 'in_app')[],
      working_days:      ws.working_days,
      weekly_digest_day: ws.weekly_digest_day,
      weekend_skip:      ws.weekend_skip,
      next_report_at:    nextReportAt?.toISO() ?? null,
      holidays_count:    holidaysCount,
    };
  }

  /**
   * Updates report schedule settings (fetch-merge-update pattern).
   * Delegates to WorkspacesRepository.update() which handles all workspace fields.
   *
   * @example
   * await service.updateSchedule(wsId, actorId, { daily_report_time: '08:30' });
   */
  async updateSchedule(
    workspaceId: WorkspaceId,
    actorUserId: UserId,
    body:        UpdateReportScheduleBody,
  ): Promise<ReportScheduleResponse> {
    const ws = await this.workspacesRepo.findById(workspaceId);
    if (!ws || ws.deleted_at) throw new AppError('WORKSPACE_NOT_FOUND');

    const merged = {
      name:             ws.name,
      timezone:         ws.timezone,
      industry_tag:     ws.industry_tag,
      retention_months: ws.retention_months,
      working_days:     body.working_days     ?? ws.working_days,
      daily_report_time: body.daily_report_time ?? this.#formatTime(ws.daily_report_time),
      weekly_digest_day: body.weekly_digest_day ?? ws.weekly_digest_day,
      report_channels:  body.report_channels  ?? ws.report_channels,
      weekend_skip:     body.weekend_skip     ?? ws.weekend_skip,
      pseudonymise:     ws.pseudonymise,
    };

    await this.withTx(async (tx) => {
      await this.workspacesRepo.update(workspaceId, merged, tx);

      await this.auditRepo.insert(
        {
          workspaceId,
          actorUserId,
          actionType:  'report_schedule.updated',
          targetType:  'workspace',
          targetId:    workspaceId,
          priorState:  {
            daily_report_time: this.#formatTime(ws.daily_report_time),
            report_channels:   ws.report_channels,
            working_days:      ws.working_days,
            weekly_digest_day: ws.weekly_digest_day,
            weekend_skip:      ws.weekend_skip,
          },
          newState:    {
            daily_report_time: merged.daily_report_time,
            report_channels:   merged.report_channels,
            working_days:      merged.working_days,
            weekly_digest_day: merged.weekly_digest_day,
            weekend_skip:      merged.weekend_skip,
          },
          metadata: { changed_fields: Object.keys(body) },
        },
        tx,
      );
    });

    // Re-register reports.daily.trigger AFTER the transaction commits (Rules
    // §5.4.3 — no external I/O inside a DB transaction). The schedule fields
    // that affect computeNextReportAt() (timezone, daily_report_time,
    // working_days, weekend_skip via holidays) may have just changed.
    await scheduleDailyReportTriggerJob(this.reportsQueue, this.workspacesRepo, this.holidayRepo, workspaceId);

    return this.getSchedule(workspaceId);
  }

  // ──────────────────────────────────────────────────────────────────────────
  // Holiday calendar
  // ──────────────────────────────────────────────────────────────────────────

  /**
   * Adds a non-working date to the workspace calendar.
   *
   * @example
   * await service.addHoliday(wsId, actorId, { date: '2026-10-02', reason: 'Gandhi Jayanti' });
   */
  async addHoliday(
    workspaceId: WorkspaceId,
    actorUserId: UserId,
    body:        CreateHolidayBody,
  ): Promise<HolidayResponse> {
    const row = await this.withTx(async (tx) => {
      let inserted;
      try {
        inserted = await this.holidayRepo.insert(
          { workspaceId, date: body.date, reason: body.reason ?? null, createdBy: actorUserId },
          tx,
        );
      } catch (err: unknown) {
        if ((err as { code?: string }).code === '23505') {
          throw new AppError('HOLIDAY_ALREADY_EXISTS', { date: body.date });
        }
        throw err;
      }

      await this.auditRepo.insert(
        {
          workspaceId,
          actorUserId,
          actionType:  'holiday.added',
          targetType:  'holiday',
          targetId:    inserted.id,
          priorState:  null,
          newState:    { date: inserted.date, reason: inserted.reason },
          metadata:    {},
        },
        tx,
      );

      return inserted;
    });

    // A new holiday can change the next computeNextReportAt() result
    // (Rules §5.4.3 — re-schedule after the transaction commits).
    await scheduleDailyReportTriggerJob(this.reportsQueue, this.workspacesRepo, this.holidayRepo, workspaceId);

    return this.#toHolidayResponse(row);
  }

  async listHolidays(
    workspaceId: WorkspaceId,
    query:       z.infer<typeof ListHolidaysQuerySchema>,
  ): Promise<HolidayResponse[]> {
    const rows = await this.holidayRepo.listForWorkspace(
      workspaceId, query.year ?? null, query.month ?? null,
    );
    return rows.map(r => this.#toHolidayResponse(r));
  }

  async deleteHoliday(holidayId: HolidayId, workspaceId: WorkspaceId, actorUserId: UserId): Promise<void> {
    const existing = await this.holidayRepo.findById(holidayId, workspaceId);
    if (!existing) throw new AppError('HOLIDAY_NOT_FOUND');

    await this.withTx(async (tx) => {
      await this.holidayRepo.delete(holidayId, workspaceId, tx);

      await this.auditRepo.insert(
        {
          workspaceId,
          actorUserId,
          actionType:  'holiday.removed',
          targetType:  'holiday',
          targetId:    holidayId,
          priorState:  { date: existing.date, reason: existing.reason },
          newState:    null,
          metadata:    {},
        },
        tx,
      );
    });

    // A removed holiday can change the next computeNextReportAt() result
    // (Rules §5.4.3 — re-schedule after the transaction commits).
    await scheduleDailyReportTriggerJob(this.reportsQueue, this.workspacesRepo, this.holidayRepo, workspaceId);
  }

  // ──────────────────────────────────────────────────────────────────────────
  // Leave entries
  // ──────────────────────────────────────────────────────────────────────────

  /**
   * Logs a leave period for a member.
   * Both admins and the developer themselves may call this.
   * The controller enforces ownership: developers may only log their own leave.
   *
   * @example
   * await service.addLeave(membershipId, wsId, actorId, {
   *   start_date: '2026-08-01', end_date: '2026-08-14', reason: 'Annual leave'
   * });
   */
  async addLeave(
    membershipId: MembershipId,
    workspaceId:  WorkspaceId,
    actorUserId:  UserId,
    body:         CreateLeaveEntryBody,
  ): Promise<LeaveEntryResponse> {
    return this.withTx(async (tx) => {
      const row = await this.leaveRepo.insert(
        {
          membershipId,
          workspaceId,
          startDate: body.start_date,
          endDate:   body.end_date,
          reason:    body.reason ?? null,
          loggedBy:  actorUserId,
        },
        tx,
      );

      await this.auditRepo.insert(
        {
          workspaceId,
          actorUserId,
          actionType:  'leave.logged',
          targetType:  'leave_entry',
          targetId:    row.id,
          priorState:  null,
          newState:    { membership_id: membershipId, start_date: row.start_date, end_date: row.end_date },
          metadata:    { logged_on_behalf: actorUserId !== (row.logged_by as string) },
        },
        tx,
      );

      return this.#toLeaveResponse(row);
    });
  }

  async listLeaveForWorkspace(
    workspaceId: WorkspaceId,
    query:       z.infer<typeof ListLeaveQuerySchema>,
  ): Promise<LeaveEntryResponse[]> {
    const rows = await this.leaveRepo.listForWorkspace(
      workspaceId, query.from_date ?? null, query.to_date ?? null,
    );
    return rows.map(r => this.#toLeaveResponse(r));
  }

  async listLeaveForMembership(membershipId: MembershipId, workspaceId: WorkspaceId): Promise<LeaveEntryResponse[]> {
    const rows = await this.leaveRepo.listForMembership(membershipId, workspaceId);
    return rows.map(r => this.#toLeaveResponse(r));
  }

  async deleteLeave(leaveId: LeaveEntryId, workspaceId: WorkspaceId, actorUserId: UserId): Promise<void> {
    const existing = await this.leaveRepo.findById(leaveId, workspaceId);
    if (!existing) throw new AppError('LEAVE_ENTRY_NOT_FOUND');

    await this.withTx(async (tx) => {
      await this.leaveRepo.delete(leaveId, workspaceId, tx);

      await this.auditRepo.insert(
        {
          workspaceId,
          actorUserId,
          actionType:  'leave.removed',
          targetType:  'leave_entry',
          targetId:    leaveId,
          priorState:  { start_date: existing.start_date, end_date: existing.end_date, membership_id: existing.membership_id },
          newState:    null,
          metadata:    {},
        },
        tx,
      );
    });
  }

  // ──────────────────────────────────────────────────────────────────────────
  // Private helpers
  // ──────────────────────────────────────────────────────────────────────────

  /** Postgres TIME columns return 'HH:MM:SS'; normalise to 'HH:MM'. */
  #formatTime(t: string): string {
    return t.length > 5 ? t.slice(0, 5) : t;
  }

  #toHolidayResponse(row: import('./holiday-calendar.repository.js').HolidayRow): HolidayResponse {
    return {
      id:           row.id as string,
      workspace_id: row.workspace_id as string,
      date:         row.date,
      reason:       row.reason,
      created_by:   row.created_by as string,
      created_at:   row.created_at.toISOString(),
    };
  }

  #toLeaveResponse(row: import('./leave-entries.repository.js').LeaveEntryRow): LeaveEntryResponse {
    return {
      id:            row.id as string,
      membership_id: row.membership_id as string,
      workspace_id:  row.workspace_id as string,
      start_date:    row.start_date,
      end_date:      row.end_date,
      reason:        row.reason,
      logged_by:     row.logged_by as string,
      created_at:    row.created_at.toISOString(),
    };
  }
}
