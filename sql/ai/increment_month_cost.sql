-- increment_month_cost.sql
-- Increments current_month_cost_cents for a workspace by the given delta.
-- Called by the ai.cost_persist worker (every 5 min) to drain the
-- in-process cost accumulator into the DB (Rules §9.10).
-- Returns the updated row so the caller can evaluate alert/disable thresholds.
--
-- Parameters:
--   $1  workspace_id      uuid
--   $2  cost_delta_cents  bigint  (amount to add)

UPDATE workspace_ai_settings
SET
  current_month_cost_cents = current_month_cost_cents + $2::bigint,
  updated_at               = now()
WHERE workspace_id = $1::uuid
RETURNING
  workspace_id,
  ai_enabled,
  monthly_cost_cap_cents,
  current_month_cost_cents,
  cost_alert_threshold_pct,
  last_cost_reset_at,
  updated_at;
