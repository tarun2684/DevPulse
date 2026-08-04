-- =============================================================================
-- 0034_report_weekend_holiday_handling.up.sql
-- PRD Module 5.5 — Weekend and Holiday Handling
--
-- Expand migration (Rules §6.4/§6.5 — 0033 has already been merged and is not
-- edited). Adds the columns required to represent:
--
--   1. "Holiday with activity" flagging — generate normally but record in
--      metadata that the period was a declared holiday with team activity
--      (Module 4 / 8 can read this context).
--
--   2. Weekend hold-and-roll-into-Monday — when weekend_skip = true and a
--      Saturday or Sunday has activity, that activity is NOT reported on its
--      own day. Instead it is rolled forward into the following Monday's
--      report, which then COVERS Saturday + Sunday + Monday. `covered_dates`
--      records the full set of calendar dates a report's sections were
--      aggregated from, so #buildReport can query a date range without any
--      single date's activity being double-counted across reports.
--
--   3. Leave visibility — `metadata.leave` records which developers were on
--      leave for the covered date(s), for admin visibility (Module 1).
--
-- reports.metadata JSONB:
--   {
--     "holiday": boolean,
--     "holidayReason": string | null,
--     "coveredDates": ["YYYY-MM-DD", ...],
--     "leave": [ { "membershipId": "uuid", "startDate": "YYYY-MM-DD", "endDate": "YYYY-MM-DD" } ]
--   }
--   Defaults to '{}' for pre-existing rows (Rules §5.6.7 — JSONB for
--   genuinely schemaless/contextual data; coveredDates is duplicated onto
--   the indexed `covered_dates` column below for queryability).
--
-- reports.covered_dates / report_runs.covered_dates DATE[]:
--   The full set of workspace-local calendar dates whose activity was
--   aggregated into this report. For a normally-generated single-day report
--   this is [period_date]. For a Monday report that rolled forward a held
--   weekend, this is [Saturday, Sunday, Monday]. GIN-indexed so "which report
--   (if any) covers date X" can be answered directly.
--
-- Depends on: 0033_daily_reports.up.sql
-- Down: 0034_report_weekend_holiday_handling.down.sql
-- =============================================================================

ALTER TABLE reports
  ADD COLUMN metadata      JSONB   NOT NULL DEFAULT '{}',
  ADD COLUMN covered_dates DATE[]  NOT NULL DEFAULT '{}';

ALTER TABLE report_runs
  ADD COLUMN covered_dates DATE[]  NOT NULL DEFAULT '{}';

-- Supports: "find the report (if any) that covers calendar date X" — used
-- when a regenerate request targets a date that was rolled into a later
-- Monday report (Rules §13.3, admin regenerate endpoint).
CREATE INDEX reports_covered_dates_gin_idx
  ON reports USING GIN (covered_dates);
