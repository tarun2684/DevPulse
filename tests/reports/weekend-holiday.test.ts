/**
 * Module 5.5 — Weekend and Holiday Handling: decision-table unit tests.
 *
 * resolveReportCoverage (shared/utils/schedule.ts) is a pure function — no DB
 * required (Rules §14.6). Covers the PRD §5.5 matrix:
 *
 *   holiday + no activity            -> skip
 *   holiday + activity                -> generate, holiday=true
 *   weekend + weekend_skip + no act.  -> skip
 *   weekend + weekend_skip + activity -> hold
 *   weekend + !weekend_skip           -> generate normally
 *   weekend + holiday overlap         -> weekend rule wins
 *   working day, not holiday          -> generate normally
 */

import { describe, it, expect } from 'vitest';
import { resolveReportCoverage, weekendRollupCoveredDates, addDays } from '../../src/shared/utils/schedule.js';

const TZ = 'Asia/Calcutta';
const WORKING_DAYS = [1, 2, 3, 4, 5]; // Mon-Fri

describe('resolveReportCoverage — PRD §5.5 suppression / roll-up matrix', () => {
  it('declared holiday + zero activity -> skip, no report row', () => {
    const decision = resolveReportCoverage({
      isoDate: '2026-10-02', // Friday, declared holiday
      timezone: TZ,
      workingDays: WORKING_DAYS,
      holidayDates: ['2026-10-02'],
      holidayReasons: { '2026-10-02': 'Gandhi Jayanti' },
      weekendSkip: true,
      hasActivity: false,
    });
    expect(decision).toEqual({ action: 'skip', reason: 'holiday_no_activity' });
  });

  it('declared holiday + activity -> generate normally, metadata.holiday = true with reason', () => {
    const decision = resolveReportCoverage({
      isoDate: '2026-10-02',
      timezone: TZ,
      workingDays: WORKING_DAYS,
      holidayDates: ['2026-10-02'],
      holidayReasons: { '2026-10-02': 'Gandhi Jayanti' },
      weekendSkip: true,
      hasActivity: true,
    });
    expect(decision).toEqual({
      action: 'generate',
      periodDate: '2026-10-02',
      coveredDates: ['2026-10-02'],
      holiday: true,
      holidayReason: 'Gandhi Jayanti',
    });
  });

  it('weekend + weekend_skip=true + zero activity -> skip', () => {
    const decision = resolveReportCoverage({
      isoDate: '2026-06-13', // Saturday
      timezone: TZ,
      workingDays: WORKING_DAYS,
      holidayDates: [],
      holidayReasons: {},
      weekendSkip: true,
      hasActivity: false,
    });
    expect(decision).toEqual({ action: 'skip', reason: 'weekend_no_activity' });
  });

  it('weekend + weekend_skip=true + activity -> hold (rolled into Monday)', () => {
    const decision = resolveReportCoverage({
      isoDate: '2026-06-13', // Saturday
      timezone: TZ,
      workingDays: WORKING_DAYS,
      holidayDates: [],
      holidayReasons: {},
      weekendSkip: true,
      hasActivity: true,
    });
    expect(decision).toEqual({ action: 'hold', reason: 'weekend_hold_for_monday' });
  });

  it('weekend + weekend_skip=false -> generate normally regardless of activity', () => {
    const noActivity = resolveReportCoverage({
      isoDate: '2026-06-13',
      timezone: TZ,
      workingDays: WORKING_DAYS,
      holidayDates: [],
      holidayReasons: {},
      weekendSkip: false,
      hasActivity: false,
    });
    expect(noActivity).toEqual({
      action: 'generate', periodDate: '2026-06-13', coveredDates: ['2026-06-13'], holiday: false, holidayReason: null,
    });

    const withActivity = resolveReportCoverage({
      isoDate: '2026-06-13',
      timezone: TZ,
      workingDays: WORKING_DAYS,
      holidayDates: [],
      holidayReasons: {},
      weekendSkip: false,
      hasActivity: true,
    });
    expect(withActivity.action).toBe('generate');
  });

  it('weekend AND declared holiday overlap, zero activity -> skip', () => {
    const decision = resolveReportCoverage({
      isoDate: '2026-06-13', // Saturday, also a declared holiday
      timezone: TZ,
      workingDays: WORKING_DAYS,
      holidayDates: ['2026-06-13'],
      holidayReasons: { '2026-06-13': 'Special holiday' },
      weekendSkip: true,
      hasActivity: false,
    });
    expect(decision).toEqual({ action: 'skip', reason: 'holiday_no_activity' });
  });

  it('weekend AND declared holiday overlap, with activity -> hold per weekend rule', () => {
    const decision = resolveReportCoverage({
      isoDate: '2026-06-13',
      timezone: TZ,
      workingDays: WORKING_DAYS,
      holidayDates: ['2026-06-13'],
      holidayReasons: { '2026-06-13': 'Special holiday' },
      weekendSkip: true,
      hasActivity: true,
    });
    expect(decision).toEqual({ action: 'hold', reason: 'weekend_hold_for_monday' });
  });

  it('working day, not a holiday -> generate normally', () => {
    const decision = resolveReportCoverage({
      isoDate: '2026-06-15', // Monday
      timezone: TZ,
      workingDays: WORKING_DAYS,
      holidayDates: [],
      holidayReasons: {},
      weekendSkip: true,
      hasActivity: false,
    });
    expect(decision).toEqual({
      action: 'generate', periodDate: '2026-06-15', coveredDates: ['2026-06-15'], holiday: false, holidayReason: null,
    });
  });
});

describe('weekendRollupCoveredDates / addDays', () => {
  it('returns [Saturday, Sunday, Monday] for a given Monday', () => {
    expect(weekendRollupCoveredDates('2026-06-15')).toEqual(['2026-06-13', '2026-06-14', '2026-06-15']);
  });

  it('addDays handles negative offsets across month boundaries', () => {
    expect(addDays('2026-07-01', -1)).toBe('2026-06-30');
    expect(addDays('2026-06-30', 1)).toBe('2026-07-01');
  });
});
