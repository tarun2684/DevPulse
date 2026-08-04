-- Rollback migration 0063
-- Removes the monthly cost columns added to workspace_ai_settings.

ALTER TABLE workspace_ai_settings
  DROP COLUMN IF EXISTS monthly_cost_cap_cents,
  DROP COLUMN IF EXISTS current_month_cost_cents,
  DROP COLUMN IF EXISTS cost_alert_threshold_pct,
  DROP COLUMN IF EXISTS last_cost_reset_at;
