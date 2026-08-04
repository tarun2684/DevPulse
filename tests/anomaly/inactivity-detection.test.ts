/**
 * Module 8.1 — Inactivity Detection: suppression-rule and streak-counting
 * unit tests for InactivityDetectionService.
 *
 * Covers the PRD §8.1 suppression matrix — ALL must be checked before
 * flagging:
 *   1. PR/review/comment activity that day -> suppress (still active)
 *   2. declared holiday                     -> suppress
 *   3. leave_entry covering the day         -> suppress
 *   4. not a workspace working day          -> suppress
 *
 * And the consecutive-working-day counting rule: suppressed days are
 * skipped entirely (neither count toward nor reset the streak).
 */

import { describe, it, expect, vi } from 'vitest';
import { InactivityDetectionService } from '../../src/modules/anomaly/inactivity-detection.service.js';
import type { InactivityDetectionRepository, DailyActivityRow } from '../../src/modules/anomaly/inactivity-detection.repository.js';
import type { LeaveEntriesRepository } from '../../src/modules/report-schedule/leave-entries.repository.js';
import type { HolidayCalendarRepository } from '../../src/modules/report-schedule/holiday-calendar.repository.js';
import type { AnomalyService } from '../../src/modules/anomaly/anomaly.service.js';

const WS_ID  = '00000000-0000-0000-0000-000000000001' as any;
const MID_1  = '10000000-0000-0000-0000-000000000001' as any;
const TZ     = 'Asia/Calcutta';
const WORKING_DAYS = [1, 2, 3, 4, 5]; // Mon-Fri

interface BuildOptions {
  activityRows?:   DailyActivityRow[];
  holidayDates?:   string[];
  leaveDates?:      Set<string>;
  existingRun?:     boolean;
  lastActiveDate?:  string | null;
}

function buildService(opts: BuildOptions = {}) {
  const inactivityRepo = {
    listActiveDevelopers: vi.fn().mockResolvedValue([{ membership_id: MID_1, full_name: 'Priya Shah' }]),
    findActivityRange:    vi.fn().mockResolvedValue(opts.activityRows ?? []),
    findLastActiveDate:   vi.fn().mockResolvedValue(opts.lastActiveDate ?? null),
    recordRun:            vi.fn().mockResolvedValue(undefined),
    hasRun:               vi.fn().mockResolvedValue(opts.existingRun ?? false),
  } as unknown as InactivityDetectionRepository;

  const leaveDates = opts.leaveDates ?? new Set<string>();
  const leaveRepo = {
    isMemberOnLeave: vi.fn(async (_mid: unknown, date: string) => leaveDates.has(date)),
  } as unknown as LeaveEntriesRepository;

  const holidayRepo = {
    listDatesForWorkspace: vi.fn().mockResolvedValue(opts.holidayDates ?? []),
  } as unknown as HolidayCalendarRepository;

  let nextAnomalyId = 1;
  const anomalyService = {
    refreshOrRecordAnomaly: vi.fn(async (input: any) => ({
      id: `anomaly-${nextAnomalyId++}`,
      workspace_id: input.workspaceId,
      type: input.type,
      severity: input.severity,
      subject_type: input.subjectType,
      subject_id: input.subjectId,
      detail: input.detail,
      acknowledged: false,
      acknowledged_by_user_id: null,
      acknowledged_at: null,
      detected_at: input.detectedAt ?? new Date(),
      created_at: new Date(),
    })),
  } as unknown as AnomalyService;

  const logger = { info: vi.fn(), error: vi.fn() };

  const service = new InactivityDetectionService({
    inactivityRepo, leaveRepo, holidayRepo, anomalyService, logger,
  });

  return { service, inactivityRepo, leaveRepo, holidayRepo, anomalyService, logger };
}

function activity(date: string, opts: { commit?: boolean; other?: boolean } = {}): DailyActivityRow {
  return { date, has_commit_activity: opts.commit ?? false, has_other_activity: opts.other ?? false };
}

describe('InactivityDetectionService — suppression rules and streak counting', () => {
  it('zero commits + zero PR/review/comment activity for 2 consecutive working days -> flagged', async () => {
    // checkDate = Wed 2026-06-17. Walk back: Wed (inactive), Tue (inactive) -> threshold 2 reached.
    const { service, anomalyService, inactivityRepo } = buildService({ activityRows: [] });

    const results = await service.runForWorkspace(WS_ID, '2026-06-17', {
      timezone: TZ, workingDays: WORKING_DAYS, inactivityDaysThreshold: 2,
    });

    expect(results).toHaveLength(1);
    expect(results[0]!.flagged).toBe(true);
    expect(results[0]!.consecutiveDays).toBe(7);
    expect(anomalyService.refreshOrRecordAnomaly).toHaveBeenCalledTimes(1);
    expect(anomalyService.refreshOrRecordAnomaly).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'inactivity', severity: 'warning', subjectType: 'developer', subjectId: MID_1,
        detail: expect.objectContaining({ consecutive_days: 7 }),
      }),
    );
    expect(inactivityRepo.recordRun).toHaveBeenCalledWith(
      expect.objectContaining({ flagged: true, checkDate: '2026-06-17' }),
    );
  });

  it('suppression rule 1 — PR activity (no commits) on checkDate breaks the streak immediately', async () => {
    const { service, anomalyService } = buildService({
      activityRows: [activity('2026-06-17', { other: true })], // PR/review/comment, zero commits
    });

    const results = await service.runForWorkspace(WS_ID, '2026-06-17', {
      timezone: TZ, workingDays: WORKING_DAYS, inactivityDaysThreshold: 2,
    });

    expect(results[0]!.flagged).toBe(false);
    expect(results[0]!.consecutiveDays).toBe(0);
    expect(anomalyService.refreshOrRecordAnomaly).not.toHaveBeenCalled();
  });

  it('suppression rule 2 — declared holiday is skipped and does not count toward the streak', async () => {
    // checkDate = Mon 2026-06-15. Mon is a holiday -> skipped. Walk continues to
    // Sun (weekend, skipped), Sat (weekend, skipped), Fri (inactive, day 1), Thu (inactive, day 2) -> flagged.
    const { service } = buildService({
      activityRows: [],
      holidayDates: ['2026-06-15'],
    });

    const results = await service.runForWorkspace(WS_ID, '2026-06-15', {
      timezone: TZ, workingDays: WORKING_DAYS, inactivityDaysThreshold: 2,
    });

    expect(results[0]!.flagged).toBe(true);
    expect(results[0]!.consecutiveDays).toBe(7);
  });

  it('suppression rule 3 — leave_entry covering the day is skipped and does not count toward the streak', async () => {
    // checkDate = Wed 2026-06-17. Wed on leave -> skipped. Tue inactive (day 1), Mon inactive (day 2) -> flagged.
    const { service } = buildService({
      activityRows: [],
      leaveDates: new Set(['2026-06-17']),
    });

    const results = await service.runForWorkspace(WS_ID, '2026-06-17', {
      timezone: TZ, workingDays: WORKING_DAYS, inactivityDaysThreshold: 2,
    });

    expect(results[0]!.flagged).toBe(true);
    expect(results[0]!.consecutiveDays).toBe(7);
  });

  it('suppression rule 4 — non-working days (weekend) are skipped and do not count toward the streak', async () => {
    // checkDate = Mon 2026-06-15 (Monday). Walking back: Mon inactive (day 1),
    // Sun/Sat skipped (weekend), Fri inactive (day 2) -> flagged at threshold 2,
    // proving the weekend gap did not reset or extend the count.
    const { service } = buildService({ activityRows: [] });

    const results = await service.runForWorkspace(WS_ID, '2026-06-15', {
      timezone: TZ, workingDays: WORKING_DAYS, inactivityDaysThreshold: 2,
    });

    expect(results[0]!.flagged).toBe(true);
    expect(results[0]!.consecutiveDays).toBe(7);
  });

  it('all four suppression rules combined can still allow a streak to accumulate across gaps', async () => {
    // checkDate = Tue 2026-06-23.
    // Tue: inactive (day1). Mon: holiday (skip). Sun/Sat: weekend (skip).
    // Fri: on leave (skip). Thu: inactive (day2) -> threshold 2 reached.
    const { service } = buildService({
      activityRows: [],
      holidayDates: ['2026-06-22'],
      leaveDates: new Set(['2026-06-19']),
    });

    const results = await service.runForWorkspace(WS_ID, '2026-06-23', {
      timezone: TZ, workingDays: WORKING_DAYS, inactivityDaysThreshold: 2,
    });

    expect(results[0]!.flagged).toBe(true);
    expect(results[0]!.consecutiveDays).toBe(7);
  });

  it('below threshold -> not flagged, run recorded as not-flagged', async () => {
    // checkDate = Wed 2026-06-17, threshold 5. Active 3 working days back
    // (Fri 2026-06-12 had a commit) caps the streak at Wed/Tue/Mon = 3,
    // short of the threshold of 5.
    const { service, inactivityRepo, anomalyService } = buildService({
      activityRows: [activity('2026-06-12', { commit: true })],
    });

    const results = await service.runForWorkspace(WS_ID, '2026-06-17', {
      timezone: TZ, workingDays: WORKING_DAYS, inactivityDaysThreshold: 5,
    });

    expect(results[0]!.flagged).toBe(false);
    expect(results[0]!.consecutiveDays).toBe(3);
    expect(anomalyService.refreshOrRecordAnomaly).not.toHaveBeenCalled();
    expect(inactivityRepo.recordRun).toHaveBeenCalledWith(
      expect.objectContaining({ flagged: false }),
    );
  });

  it('idempotency — a job replayed for the same (workspace, membership, checkDate) is a no-op', async () => {
    const { service, anomalyService, inactivityRepo } = buildService({ existingRun: true });

    const results = await service.runForWorkspace(WS_ID, '2026-06-17', {
      timezone: TZ, workingDays: WORKING_DAYS, inactivityDaysThreshold: 2,
    });

    expect(results[0]!.skippedReplay).toBe(true);
    expect(anomalyService.refreshOrRecordAnomaly).not.toHaveBeenCalled();
    expect(inactivityRepo.findActivityRange).not.toHaveBeenCalled();
  });

  it('detail includes last_active_date sourced from the most recent activity row', async () => {
    const { service, anomalyService } = buildService({
      activityRows: [],
      lastActiveDate: '2026-06-12',
    });

    await service.runForWorkspace(WS_ID, '2026-06-17', {
      timezone: TZ, workingDays: WORKING_DAYS, inactivityDaysThreshold: 2,
    });

    expect(anomalyService.refreshOrRecordAnomaly).toHaveBeenCalledWith(
      expect.objectContaining({ detail: expect.objectContaining({ last_active_date: '2026-06-12' }) }),
    );
  });

  it('one developer failing does not abort the batch for other developers', async () => {
    const inactivityRepo = {
      listActiveDevelopers: vi.fn().mockResolvedValue([
        { membership_id: MID_1, full_name: 'Priya Shah' },
        { membership_id: 'mid-2', full_name: 'Sam Lee' },
      ]),
      findActivityRange: vi.fn()
        .mockRejectedValueOnce(new Error('db blip'))
        .mockResolvedValueOnce([]),
      findLastActiveDate: vi.fn().mockResolvedValue(null),
      recordRun: vi.fn().mockResolvedValue(undefined),
      hasRun: vi.fn().mockResolvedValue(false),
    } as unknown as InactivityDetectionRepository;

    const holidayRepo = { listDatesForWorkspace: vi.fn().mockResolvedValue([]) } as unknown as HolidayCalendarRepository;
    const leaveRepo = { isMemberOnLeave: vi.fn().mockResolvedValue(false) } as unknown as LeaveEntriesRepository;
    const anomalyService = {
      refreshOrRecordAnomaly: vi.fn().mockResolvedValue({
        id: 'anomaly-1', detail: {}, detected_at: new Date(), created_at: new Date(),
      }),
    } as unknown as AnomalyService;
    const logger = { info: vi.fn(), error: vi.fn() };

    const service = new InactivityDetectionService({ inactivityRepo, leaveRepo, holidayRepo, anomalyService, logger });

    const results = await service.runForWorkspace(WS_ID, '2026-06-17', {
      timezone: TZ, workingDays: WORKING_DAYS, inactivityDaysThreshold: 2,
    });

    expect(logger.error).toHaveBeenCalledWith('anomaly.inactivity.check_failed', expect.objectContaining({ membershipId: MID_1 }));
    expect(results).toHaveLength(1); // only the second developer's result, first one errored
    expect(results[0]!.flagged).toBe(true);
  });
});
