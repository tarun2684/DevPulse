/**
 * Timezone-aware scheduling utilities for the report engine.
 *
 * Rules §12.9: MUST NOT hardcode UTC offsets.  All date/time operations use
 * the workspace's IANA timezone string resolved at runtime via luxon.
 *
 * Key principle: holiday dates and leave dates are stored as DATE values
 * (no timezone).  Before comparing, convert any UTC timestamp to the workspace
 * local date.  This ensures "Tuesday in New York" maps correctly even when
 * the UTC event happened at midnight UTC on Wednesday.
 *
 * Usage in workers (Phase 7 report engine, Phase 9 anomaly detection):
 *
 *   import { toWorkspaceDate, computeNextReportAt, shouldSuppressReport } from '…/schedule.js';
 *
 *   const localDate = toWorkspaceDate(new Date(), workspace.timezone);
 *   const isHol     = holidays.includes(localDate);
 *   const nextRun   = computeNextReportAt({ timezone: ws.timezone, … });
 */

import { DateTime, type DurationLike } from 'luxon';

// ---------------------------------------------------------------------------
// Date conversion
// ---------------------------------------------------------------------------

/**
 * Converts a UTC Date (or ISO string) to the workspace's local ISO date.
 * Returns a YYYY-MM-DD string that can be compared against holiday dates
 * and leave entry dates stored in the database.
 *
 * @example
 * toWorkspaceDate(new Date('2026-06-05T23:30:00Z'), 'Asia/Calcutta')
 * // → '2026-06-06'  (already Friday in IST +05:30)
 */
export function toWorkspaceDate(timestamp: Date | string, timezone: string): string {
  const dt = typeof timestamp === 'string'
    ? DateTime.fromISO(timestamp, { zone: 'utc' }).setZone(timezone)
    : DateTime.fromJSDate(timestamp, { zone: 'utc' }).setZone(timezone);
  const iso = dt.toISODate();
  if (!iso) throw new Error(`Cannot convert ${String(timestamp)} to ISO date in zone ${timezone}`);
  return iso;
}

/**
 * Returns the ISO weekday number (1=Monday … 7=Sunday) for a date string
 * interpreted in the given timezone.
 *
 * @example
 * toWeekday('2026-06-05', 'Asia/Calcutta')  // → 5 (Friday)
 */
export function toWeekday(isoDate: string, timezone: string): number {
  return DateTime.fromISO(isoDate, { zone: timezone }).weekday;
}

// ---------------------------------------------------------------------------
// Working-day helpers
// ---------------------------------------------------------------------------

/**
 * Returns true when the given ISO date falls on a configured working day.
 *
 * @param isoDate     YYYY-MM-DD
 * @param workingDays ISO weekday numbers, e.g. [1,2,3,4,5] for Mon–Fri
 * @param timezone    IANA timezone — used to resolve the weekday correctly
 *
 * @example
 * isWorkingDay('2026-06-05', [1,2,3,4,5], 'Asia/Calcutta')  // → true (Friday)
 * isWorkingDay('2026-06-06', [1,2,3,4,5], 'Asia/Calcutta')  // → false (Saturday)
 */
export function isWorkingDay(isoDate: string, workingDays: number[], timezone: string): boolean {
  return workingDays.includes(toWeekday(isoDate, timezone));
}

/**
 * Returns true when isoDate appears in the holiday set.
 * Comparison is exact (YYYY-MM-DD string equality).
 *
 * @param isoDate      YYYY-MM-DD workspace local date
 * @param holidayDates Array of YYYY-MM-DD strings loaded from holiday_calendar
 */
export function isHoliday(isoDate: string, holidayDates: string[]): boolean {
  return holidayDates.includes(isoDate);
}

/**
 * Returns true when a report should be suppressed for the given date.
 * Combines: not a working day OR is a declared holiday.
 */
export function shouldSuppressReport(
  isoDate:      string,
  workingDays:  number[],
  timezone:     string,
  holidayDates: string[],
): boolean {
  return !isWorkingDay(isoDate, workingDays, timezone) || isHoliday(isoDate, holidayDates);
}

// ---------------------------------------------------------------------------
// Report trigger time computation
// ---------------------------------------------------------------------------

export interface ReportScheduleConfig {
  /** IANA timezone string, e.g. 'Asia/Calcutta'. */
  timezone:         string;
  /** HH:MM string interpreted in workspace local time, e.g. '09:00'. */
  dailyReportTime:  string;
  /** ISO weekday numbers for working days, e.g. [1,2,3,4,5]. */
  workingDays:      number[];
  /** YYYY-MM-DD strings of declared holidays. */
  holidayDates:     string[];
}

/**
 * Computes the next daily report trigger time in UTC.
 * Scans forward up to 14 days to find the next working, non-holiday day.
 * Returns null if no valid day found within 14 days (unusual but defensive).
 *
 * The report fires at `dailyReportTime` in workspace local time.
 * If today's report time has already passed, the next occurrence is tomorrow
 * (or the next valid working day after today).
 *
 * Rules §12.9: All computations use the workspace IANA timezone — no
 * hardcoded UTC offsets.
 *
 * @example
 * const nextAt = computeNextReportAt({
 *   timezone: 'Asia/Calcutta',
 *   dailyReportTime: '09:00',
 *   workingDays: [1,2,3,4,5],
 *   holidayDates: ['2026-06-05'],
 * });
 * // → DateTime in UTC representing 09:00 IST on the next valid working day
 */
export function computeNextReportAt(config: ReportScheduleConfig): DateTime | null {
  const [hours, minutes] = config.dailyReportTime.split(':').map(Number) as [number, number];
  const now = DateTime.now().setZone(config.timezone);

  for (let dayOffset = 0; dayOffset < 14; dayOffset++) {
    const candidate    = now.plus({ days: dayOffset });
    const candidateDay = candidate.startOf('day');
    const reportAt     = candidateDay.set({ hour: hours, minute: minutes, second: 0, millisecond: 0 });
    const isoDate      = candidateDay.toISODate() ?? '';

    // Skip if already past for today
    if (dayOffset === 0 && now >= reportAt) continue;

    // Skip non-working days and holidays
    if (!isWorkingDay(isoDate, config.workingDays, config.timezone)) continue;
    if (isHoliday(isoDate, config.holidayDates)) continue;

    return reportAt.toUTC();
  }

  return null;
}

/**
 * Computes the next weekly digest trigger time in UTC.
 * The digest fires on `weeklyDigestDay` (1=Mon…7=Sun) at `digestTime`
 * in workspace local time.
 *
 * @param weeklyDigestDay  ISO weekday number (1–7), e.g. 5 for Friday
 * @param digestTime       HH:MM string in workspace local time
 * @param timezone         IANA timezone
 *
 * @example
 * computeNextDigestAt(5, '17:00', 'Asia/Calcutta')
 * // → next Friday at 17:00 IST in UTC
 */
export function computeNextDigestAt(
  weeklyDigestDay: number,
  digestTime:      string,
  timezone:        string,
): DateTime {
  const [hours, minutes] = digestTime.split(':').map(Number) as [number, number];
  const now = DateTime.now().setZone(timezone);

  // Days until the next occurrence of weeklyDigestDay
  let daysUntil = (weeklyDigestDay - now.weekday + 7) % 7;

  // If today IS the digest day but the time hasn't passed yet, use today.
  // If today IS the digest day and the time has passed, advance 7 days.
  if (daysUntil === 0) {
    const todayDigest = now.startOf('day').set({ hour: hours, minute: minutes, second: 0 });
    if (now >= todayDigest) daysUntil = 7;
  }

  return now
    .startOf('day')
    .plus({ days: daysUntil })
    .set({ hour: hours, minute: minutes, second: 0, millisecond: 0 })
    .toUTC();
}

// ---------------------------------------------------------------------------
// Leave / inactivity helpers
// ---------------------------------------------------------------------------

/**
 * Returns true when any leave entry in `leaveRanges` covers `isoDate`.
 * Used by the anomaly detection worker to suppress inactivity flags.
 *
 * @param isoDate     YYYY-MM-DD workspace local date
 * @param leaveRanges Array of { start_date, end_date } from leave_entries
 *
 * @example
 * isMemberOnLeave('2026-06-10', [{ start_date: '2026-06-09', end_date: '2026-06-11' }])
 * // → true
 */
export function isMemberOnLeave(
  isoDate:     string,
  leaveRanges: Array<{ start_date: string; end_date: string }>,
): boolean {
  return leaveRanges.some(r => isoDate >= r.start_date && isoDate <= r.end_date);
}

/**
 * Formats an IANA timezone offset for display (not for computation).
 * Returns a string like "IST (UTC+05:30)" or "EST (UTC-05:00)".
 * MUST NOT be used to compute timestamps — use the IANA zone directly.
 */
export function formatTimezoneDisplay(timezone: string): string {
  const dt     = DateTime.now().setZone(timezone);
  const offset = dt.toFormat('ZZ');   // e.g. '+05:30'
  const abbr   = dt.toFormat('ZZZZ'); // e.g. 'IST'
  return `${abbr} (UTC${offset})`;
}

// ---------------------------------------------------------------------------
// Weekend / holiday suppression + roll-up (PRD §5.5)
// ---------------------------------------------------------------------------

/** Returns the ISO date string `days` calendar days after `isoDate` (negative for before). */
export function addDays(isoDate: string, days: number): string {
  return DateTime.fromISO(isoDate, { zone: 'utc' }).plus({ days }).toISODate()!;
}

export type ReportCoverageDecision =
  | { action: 'skip'; reason: 'holiday_no_activity' | 'weekend_no_activity' }
  | { action: 'generate'; periodDate: string; coveredDates: string[]; holiday: boolean; holidayReason: string | null }
  | { action: 'hold'; reason: 'weekend_hold_for_monday' };

/**
 * Resolves what reports.daily.generate should do for `isoDate`, per PRD §5.5:
 *
 *   - Declared holiday + zero activity        -> skip (no `reports` row)
 *   - Declared holiday + activity              -> generate, metadata.holiday = true
 *   - Weekend + weekend_skip + zero activity   -> skip
 *   - Weekend + weekend_skip + activity        -> hold (rolled into Monday's report)
 *   - Weekend + !weekend_skip                  -> generate normally
 *   - Weekend AND holiday (overlap)            -> zero activity -> skip;
 *                                                  activity      -> hold (weekend rule wins)
 *
 * `hasActivity` must already reflect whether `isoDate` has any team activity
 * (caller queries dev_daily_aggregates — this function is pure).
 *
 * @example
 * resolveReportCoverage({
 *   isoDate: '2026-06-13', timezone: 'Asia/Calcutta', workingDays: [1,2,3,4,5],
 *   holidayDates: [], holidayReasons: {}, weekendSkip: true, hasActivity: false,
 * })
 * // Saturday, weekend_skip, no activity -> { action: 'skip', reason: 'weekend_no_activity' }
 */
export function resolveReportCoverage(input: {
  isoDate:        string;
  timezone:       string;
  workingDays:    number[];
  holidayDates:   string[];
  holidayReasons: Record<string, string | null>;
  weekendSkip:    boolean;
  hasActivity:    boolean;
}): ReportCoverageDecision {
  const { isoDate, timezone, workingDays, holidayDates, holidayReasons, weekendSkip, hasActivity } = input;

  const holiday    = isHoliday(isoDate, holidayDates);
  const isWeekend  = !isWorkingDay(isoDate, workingDays, timezone);

  if (holiday && !isWeekend) {
    if (!hasActivity) return { action: 'skip', reason: 'holiday_no_activity' };
    return {
      action:        'generate',
      periodDate:    isoDate,
      coveredDates:  [isoDate],
      holiday:       true,
      holidayReason: holidayReasons[isoDate] ?? null,
    };
  }

  if (isWeekend) {
    if (!weekendSkip) {
      return {
        action:        'generate',
        periodDate:    isoDate,
        coveredDates:  [isoDate],
        holiday,
        holidayReason: holiday ? (holidayReasons[isoDate] ?? null) : null,
      };
    }
    if (!hasActivity) {
      return { action: 'skip', reason: holiday ? 'holiday_no_activity' : 'weekend_no_activity' };
    }
    return { action: 'hold', reason: 'weekend_hold_for_monday' };
  }

  // Working day, not a holiday.
  return { action: 'generate', periodDate: isoDate, coveredDates: [isoDate], holiday: false, holidayReason: null };
}

/**
 * Given a Monday's ISO date, returns [Saturday, Sunday, Monday] — the
 * coveredDates set for a report that rolled forward held weekend activity.
 *
 * @example
 * weekendRollupCoveredDates('2026-06-15') // Monday
 * // → ['2026-06-13', '2026-06-14', '2026-06-15']
 */
export function weekendRollupCoveredDates(mondayIsoDate: string): string[] {
  return [addDays(mondayIsoDate, -2), addDays(mondayIsoDate, -1), mondayIsoDate];
}
