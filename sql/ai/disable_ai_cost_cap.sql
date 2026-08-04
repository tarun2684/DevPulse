-- disable_ai_cost_cap.sql
-- Auto-disables AI for a workspace when monthly cost cap is exhausted (100%).
-- Called inside a transaction that also writes an audit_log entry
-- (action_type='ai_disabled_by_cost_cap') — Rules §4.7.1.
-- Only updates if ai_enabled is currently TRUE to avoid duplicate audit entries.
--
-- Parameters:
--   $1  workspace_id  uuid

UPDATE workspace_ai_settings
SET
  ai_enabled  = false,
  updated_at  = now()
WHERE workspace_id = $1::uuid
  AND ai_enabled   = true
RETURNING workspace_id, ai_enabled, monthly_cost_cap_cents, current_month_cost_cents, updated_at;
