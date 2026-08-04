/**
 * working-days.ts
 * Shared utility for working-day normalisation (PRD §7.5, Rules §12.9).
 *
 * Used by comparative views to convert raw metric totals (commits, lines,
 * PRs) into per-working-day rates so ranges of different calendar lengths
 * can be compared fairly.
 *
 * "Working day" definition per workspace:
 *   A calendar date qualifies as a working day if:
 *     (a) its ISO weekday (1=Mon … 7=Sun) appears in workspace.working_days, AND
 *     (b) it is NOT in the workspace's holiday_calendar.
 *
 * No timezone conversion is done here — callers supply dates already in
 * the workspace's local timezone (same contract as dev_daily_aggregates.date
 * and holiday_calendar.date which are both stored without timezone).
 */

/**
 * Count working days in the inclusive range [dateFrom, dateTo].
 *
 * @param dateFrom  YYYY-MM-DD string, inclusive range start (workspace-local)
 * @param dateTo    YYYY-MM-DD string, inclusive range end   (workspace-local)
 * @param workingDays  Array of ISO weekday numbers that count as working days
 *                     (1=Mon … 7=Sun). e.g. [1,2,3,4,5] for Mon–Fri.
 * @param holidays  Set of holiday DATE strings (YYYY-MM-DD) in the workspace.
 *                  These are excluded even if the weekday would qualify.
 * @returns Number of qualifying calendar dates. Returns 0 if dateTo < dateFrom.
 *
 * @example
 * // Mon–Fri workspace, no holidays — 2-week range
 * countWorkingDays('2026-06-01', '2026-06-14', [1,2,3,4,5], new Set());
 * // → 10
 *
 * @example
 * // Same range but Jun 5 is a holiday
 * countWorkingDays('2026-06-01', '2026-06-14', [1,2,3,4,5], new Set(['2026-06-05']));
 * // → 9
 */
export function countWorkingDays(
  dateFrom:    string,
  dateTo:      string,
  workingDays: readonly number[],
  holidays:    ReadonlySet<string>,
): number {
  const wdSet = new Set(workingDays);
  let count   = 0;

  const start = new Date(dateFrom + 'T00:00:00Z');
  const end   = new Date(dateTo   + 'T00:00:00Z');

  const cur = new Date(start);
  while (cur <= end) {
    const iso    = cur.toISOString().slice(0, 10);
    // getUTCDay() returns 0=Sun … 6=Sat; convert to ISO 1=Mon … 7=Sun
    const wd     = cur.getUTCDay() === 0 ? 7 : cur.getUTCDay();
    if (wdSet.has(wd) && !holidays.has(iso)) {
      count++;
    }
    cur.setUTCDate(cur.getUTCDate() + 1);
  }

  return count;
}

/**
 * Normalise a raw total to a per-working-day rate.
 * Returns null when workingDayCount is 0 (avoids divide-by-zero; callers
 * should render this as "—" or "N/A").
 *
 * @example
 * normaliseToWorkingDay(50, 10);  // → 5.0
 * normaliseToWorkingDay(50, 0);   // → null
 */
export function normaliseToWorkingDay(
  total:           number,
  workingDayCount: number,
): number | null {
  if (workingDayCount === 0) return null;
  return Math.round((total / workingDayCount) * 100) / 100;
}

/**
 * Label derived from a consistency_score for display in comparative views.
 * Mirrors PRD §7.3 "consistency rating".
 *
 *   Steady    — consistency_score >= 70
 *   Burst     — consistency_score >= 40 and < 70
 *   Irregular — consistency_score < 40 or null
 */
export type ConsistencyRating = 'Steady' | 'Burst' | 'Irregular';

export function consistencyRating(score: number | null): ConsistencyRating {
  if (score === null || score < 40) return 'Irregular';
  if (score < 70)                   return 'Burst';
  return 'Steady';
}
