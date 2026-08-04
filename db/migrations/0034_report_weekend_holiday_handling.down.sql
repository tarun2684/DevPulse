-- =============================================================================
-- 0034_report_weekend_holiday_handling.down.sql
-- Reverts 0034_report_weekend_holiday_handling.up.sql
-- =============================================================================

DROP INDEX IF EXISTS reports_covered_dates_gin_idx;

ALTER TABLE report_runs
  DROP COLUMN IF EXISTS covered_dates;

ALTER TABLE reports
  DROP COLUMN IF EXISTS covered_dates,
  DROP COLUMN IF EXISTS metadata;
