-- reset_month_cost.sql
-- Resets current_month_cost_cents to 0 and updates last_cost_reset_at.
-- Called by the ai.cost_month_reset repeatable BullMQ job on the 1st of
-- each month in workspace timezone (Rules §12.9 — do not hardcode UTC offsets).
-- The caller guards against double-firing by checking last_cost_reset_at < $2.
--
-- Parameters:
--   $1  workspace_id  uuid
--   $2  month_start   timestamptz  (1st of current month, workspace timezone)

UPDATE workspace_ai_settings
SET
  current_month_cost_cents = 0,
  last_cost_reset_at       = now(),
  updated_at               = now()
WHERE workspace_id      = $1::uuid
  AND last_cost_reset_at < $2::timestamptz
RETURNING workspace_id, current_month_cost_cents, last_cost_reset_at;
