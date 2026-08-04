-- =============================================================================
-- 0035_daily_report_plan_gate.up.sql
-- PRD Module 5.2 — Manager Daily Digest: plan gating
--
-- Daily reports are Starter and Growth only (PRD §5.2 / §12.1) — Free-plan
-- workspaces receive weekly reports only (Module 6). When
-- ReportsService.generateDailyReport runs for a Free workspace it now writes
-- a 'skipped' row (status='skipped', skip_reason='plan_not_eligible') to both
-- `reports` and `report_runs` instead of generating sections — mirroring the
-- forecasting precedent in migration 0030 (ai_forecast_runs.status/skip_reason).
--
-- Depends on: 0033_daily_reports.up.sql
-- Down: 0035_daily_report_plan_gate.down.sql
-- =============================================================================

-- ---------------------------------------------------------------------------
-- reports — add 'skipped' status + skip_reason
-- ---------------------------------------------------------------------------
ALTER TABLE reports
  DROP CONSTRAINT reports_status_check;

ALTER TABLE reports
  ADD CONSTRAINT reports_status_check
  CHECK (status IN ('pending', 'generating', 'delivered', 'failed', 'skipped'));

-- Populated when status = 'skipped' — e.g. 'plan_not_eligible' (Free-plan
-- workspace, daily reports are Starter/Growth only per PRD §5.2/§12.1). NULL
-- otherwise.
ALTER TABLE reports
  ADD COLUMN skip_reason TEXT;

-- ---------------------------------------------------------------------------
-- report_runs — add 'skipped' status + skip_reason
-- ---------------------------------------------------------------------------
ALTER TABLE report_runs
  DROP CONSTRAINT report_runs_status_check;

ALTER TABLE report_runs
  ADD CONSTRAINT report_runs_status_check
  CHECK (status IN ('pending', 'running', 'complete', 'failed', 'skipped'));

ALTER TABLE report_runs
  ADD COLUMN skip_reason TEXT;
