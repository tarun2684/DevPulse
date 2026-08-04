-- update_ai_settings_admin.sql
-- Upserts the full Module 11.6 workspace AI settings row including
-- monthly cost configuration. Called inside a transaction with an
-- audit_log INSERT (Rules §4.7.1).
--
-- Parameters:
--   $1   workspace_id              uuid
--   $2   ai_enabled                boolean
--   $3   provider_key              text
--   $4   insight_frequency         text  ('daily'|'weekly'|'both')
--   $5   insight_sensitivity       text  ('conservative'|'standard')
--   $6   daily_cost_cap_usd_cents  bigint
--   $7   monthly_cost_cap_cents    bigint
--   $8   cost_alert_threshold_pct  smallint

INSERT INTO workspace_ai_settings (
  workspace_id,
  ai_enabled,
  provider_key,
  insight_frequency,
  insight_sensitivity,
  daily_cost_cap_usd_cents,
  monthly_cost_cap_cents,
  cost_alert_threshold_pct
) VALUES (
  $1::uuid, $2::boolean, $3::text, $4::text, $5::text,
  $6::bigint, $7::bigint, $8::smallint
)
ON CONFLICT (workspace_id) DO UPDATE SET
  ai_enabled               = EXCLUDED.ai_enabled,
  provider_key             = EXCLUDED.provider_key,
  insight_frequency        = EXCLUDED.insight_frequency,
  insight_sensitivity      = EXCLUDED.insight_sensitivity,
  daily_cost_cap_usd_cents = EXCLUDED.daily_cost_cap_usd_cents,
  monthly_cost_cap_cents   = EXCLUDED.monthly_cost_cap_cents,
  cost_alert_threshold_pct = EXCLUDED.cost_alert_threshold_pct,
  updated_at               = now()
RETURNING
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
  updated_at;
