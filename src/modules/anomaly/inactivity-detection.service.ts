/**
 * inactivity-detection.service.ts — Module 8.1 Inactivity Detection.
 *
 * For each active developer in a workspace, walks backward day-by-day from
 * `checkDate` (workspace-local "yesterday" relative to the trigger's local
 * run time) counting CONSECUTIVE inactive WORKING days, applying all four
 * suppression rules at each day before it counts against the streak:
 *
 *   1. Developer has any PR/review/comment activity that day  → suppress (still active)
 *   2. Day is a declared holiday (holiday_calendar)            → suppress
 *   3. Developer has a leave_entry covering that day           → suppress
 *   4. Day is not a workspace working day (working_days)       → suppress
 *
 * A suppressed day does NOT break the consecutive-inactive-day streak (it
 * is simply skipped — the streak only counts unsuppressed inactive working
 * days), matching the PRD's "consecutive working days" framing: weekends/
 * holidays/leave do not reset or extend the counter, they are excluded
 * from it entirely.
 *
 * Once the streak reaches anomaly_rules.inactivity_days, ONE anomalies row
 * is written (via AnomalyService.recordAnomaly — the §8.5 contract) and the
 * idempotency ledger (migration 0048) records the run so the same
 * (workspace, membership, checkDate) is never flagged twice, even across
 * job retries (Rules §12.3).
 *
 * The anomaly row ALWAYS stores subject_id (membership_id) — consent only
 * governs whether the developer's name is surfaced downstream (in
 * GET /anomalies, the daily report risk_flags section, and immediate
 * notification routing), never whether the row is written (Rules §4.10.1 —
 * compute/read split; PRD §8.1 explicit instruction).
 */

import { DateTime } from 'luxon';
import type { InactivityDetectionRepository, ActiveDeveloperRow } from './inactivity-detection.repository.js';
import type { LeaveEntriesRepository } from '../report-schedule/leave-entries.repository.js';
import type { HolidayCalendarRepository } from '../report-schedule/holiday-calendar.repository.js';
import type { AnomalyService } from './anomaly.service.js';
import { isWorkingDay, isHoliday, addDays } from '../../shared/utils/schedule.js';
import type { WorkspaceId, MembershipId } from '../../shared/types/branded.js';

export interface InactivityDetectionServiceDeps {
  inactivityRepo: InactivityDetectionRepository;
  leaveRepo:      LeaveEntriesRepository;
  holidayRepo:    HolidayCalendarRepository;
  anomalyService: AnomalyService;
  logger: {
    info:  (m: string, ctx?: object) => void;
    error: (m: string, ctx?: object) => void;
  };
}

export interface InactivityCheckResult {
  membershipId:    MembershipId;
  flagged:          boolean;
  consecutiveDays?: number;
  lastActiveDate?:  string | null;
  skippedReplay?:   boolean;
}

const MAX_LOOKBACK_DAYS = 30; // hard ceiling — inactivity_days is capped at 7 by anomaly_rules, but holidays/leave/weekends can stretch the walk-back window; 30 is generous and bounded.

export class InactivityDetectionService {
  constructor(private readonly deps: InactivityDetectionServiceDeps) {}

  /**
   * Runs the inactivity check for every active developer in the workspace
   * for one `checkDate` (workspace-local date, 'YYYY-MM-DD' — normally
   * "yesterday" relative to the worker's local trigger time).
   *
   * @example
   * const results = await service.runForWorkspace(wsId, '2026-06-19', {
   *   timezone: 'Asia/Calcutta', workingDays: [1,2,3,4,5], inactivityDaysThreshold: 2,
   * });
   */
  async runForWorkspace(
    workspaceId: WorkspaceId,
    checkDate:   string,
    config:      { timezone: string; workingDays: number[]; inactivityDaysThreshold: number },
  ): Promise<InactivityCheckResult[]> {
    const developers   = await this.deps.inactivityRepo.listActiveDevelopers(workspaceId);
    const holidayDates  = await this.deps.holidayRepo.listDatesForWorkspace(workspaceId);

    const results: InactivityCheckResult[] = [];
    for (const dev of developers) {
      try {
        const result = await this.#checkOneDeveloper(workspaceId, dev, checkDate, config, holidayDates);
        results.push(result);
      } catch (err) {
        // Rules §8.4.6 — never swallow silently; one developer's failure
        // must not abort the rest of the workspace's batch.
        this.deps.logger.error('anomaly.inactivity.check_failed', {
          workspaceId,
          membershipId: dev.membership_id,
          checkDate,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
    return results;
  }

  async #checkOneDeveloper(
    workspaceId: WorkspaceId,
    dev:         ActiveDeveloperRow,
    checkDate:   string,
    config:      { timezone: string; workingDays: number[]; inactivityDaysThreshold: number },
    holidayDates: string[],
  ): Promise<InactivityCheckResult> {
    const { membership_id: membershipId } = dev;

    // Rules §12.3 — idempotent: a job replayed for the same (workspace,
    // membership, checkDate) is a no-op, not a duplicate evaluation.
    if (await this.deps.inactivityRepo.hasRun(workspaceId, membershipId, checkDate)) {
      return { membershipId, flagged: false, skippedReplay: true };
    }

    const oldestNeeded = addDays(checkDate, -MAX_LOOKBACK_DAYS);
    const activityRows = await this.deps.inactivityRepo.findActivityRange(membershipId, oldestNeeded, checkDate);
    const activityByDate = new Map(activityRows.map((r) => [r.date, r]));

    let consecutiveInactiveWorkingDays = 0;
    let date = checkDate;

    // Walk back up to MAX_LOOKBACK_DAYS calendar days, but stop counting
    // once the streak is comfortably past the configured threshold — we
    // only need an accurate count near the threshold for detail.consecutive_days;
    // there is no behavioural difference between "10 days inactive" and
    // "30 days inactive" for flagging purposes, and capping avoids scanning
    // the full lookback window for long-dormant developers.
    const stopAt = config.inactivityDaysThreshold + 5;

    for (let i = 0; i < MAX_LOOKBACK_DAYS && consecutiveInactiveWorkingDays < stopAt; i++) {
      // Suppression rule 4 — not a workspace working day: skip entirely,
      // does not count toward or break the streak.
      if (!isWorkingDay(date, config.workingDays, config.timezone)) {
        date = addDays(date, -1);
        continue;
      }

      // Suppression rule 2 — declared holiday: skip entirely.
      if (isHoliday(date, holidayDates)) {
        date = addDays(date, -1);
        continue;
      }

      // Suppression rule 3 — developer on leave that day: skip entirely.
      const onLeave = await this.deps.leaveRepo.isMemberOnLeave(membershipId, date);
      if (onLeave) {
        date = addDays(date, -1);
        continue;
      }

      const activity = activityByDate.get(date);
      const hasCommitActivity = activity?.has_commit_activity ?? false;
      const hasOtherActivity  = activity?.has_other_activity  ?? false;

      // Suppression rule 1 — PR/review/comment activity that day: the
      // developer is "still active" even with zero commits (PRD §8.1).
      if (hasCommitActivity || hasOtherActivity) {
        break; // streak ends here — this day was active
      }

      consecutiveInactiveWorkingDays += 1;
      date = addDays(date, -1);
    }

    if (consecutiveInactiveWorkingDays < config.inactivityDaysThreshold) {
      await this.deps.inactivityRepo.recordRun({ workspaceId, membershipId, checkDate, flagged: false });
      return { membershipId, flagged: false, consecutiveDays: consecutiveInactiveWorkingDays };
    }

    const lastActiveDate = await this.deps.inactivityRepo.findLastActiveDate(membershipId);

    // §8.5 contract — refreshOrRecordAnomaly updates an already-open
    // inactivity anomaly for this developer in place (an ongoing streak
    // does not produce a new row every day) or inserts fresh on day one of
    // the streak. Stores subject_id unconditionally (Rules §4.10.1
    // compute/read split); consent is applied downstream at read/
    // notification time, never here.
    const anomaly = await this.deps.anomalyService.refreshOrRecordAnomaly({
      workspaceId,
      type:        'inactivity',
      severity:    'warning',
      subjectType: 'developer',
      subjectId:   membershipId,
      detail: {
        consecutive_days: consecutiveInactiveWorkingDays,
        last_active_date: lastActiveDate,
      },
      detectedAt: DateTime.fromISO(checkDate, { zone: config.timezone }).endOf('day').toUTC().toJSDate(),
    });

    await this.deps.inactivityRepo.recordRun({
      workspaceId, membershipId, checkDate, flagged: true, anomalyId: anomaly.id,
    });

    this.deps.logger.info('anomaly.inactivity.flagged', {
      workspaceId, membershipId, checkDate,
      consecutiveDays: consecutiveInactiveWorkingDays,
      anomalyId: anomaly.id,
    });

    return {
      membershipId,
      flagged: true,
      consecutiveDays: consecutiveInactiveWorkingDays,
      lastActiveDate,
    };
  }
}
