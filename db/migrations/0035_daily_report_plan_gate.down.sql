-- =============================================================================
-- 0035_daily_report_plan_gate.down.sql
-- Reverts 0035_daily_report_plan_gate.up.sql
-- =============================================================================

ALTER TABLE report_runs
  DROP COLUMN skip_reason;

ALTER TABLE report_runs
  DROP CONSTRAINT report_runs_status_check;

ALTER TABLE report_runs
  ADD CONSTRAINT report_runs_status_check
  CHECK (status IN ('pending', 'running', 'complete', 'failed'));

ALTER TABLE reports
  DROP COLUMN skip_reason;

ALTER TABLE reports
  DROP CONSTRAINT reports_status_check;

ALTER TABLE reports
  ADD CONSTRAINT reports_status_check
  CHECK (status IN ('pending', 'generating', 'delivered', 'failed'));
