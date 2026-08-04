-- get_ai_settings_admin.sql
-- Returns the full Module 11.6 admin view of workspace AI settings,
-- including the monthly cost columns added by migration 0063.
--
-- Parameters:
--   $1  workspace_id  uuid

SELECT
  workspace_id,
  ai_enabled,
  provider_key,
  insight_frequency,
  insight_sensitivity,
  daily_cost_cap_usd_cents,
  monthly_cost_cap_cents,
  current_month_cost_cents,
  cost_alert_threshold_pct,
  last_cost_reset_at,
  created_at,
  updated_at
FROM workspace_ai_settings
WHERE workspace_id = $1::uuid;
