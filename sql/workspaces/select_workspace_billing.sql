-- select_workspace_billing.sql
-- Returns the minimal billing fields needed by the workspace deletion guard.
-- Updated in migration 0065: plan_id column renamed to plan.
-- Aliased as plan_id to preserve WorkspaceBillingRow interface compatibility.
--
-- Parameters:
--   $1  workspace_id  UUID
--
-- Returns NULL if no billing row exists — caller treats as subscription_status='active', plan='free'.

SELECT
  workspace_id,
  stripe_subscription_id,
  subscription_status,
  plan                AS plan_id,   -- aliased for WorkspaceBillingRow.plan_id backwards-compat
  current_period_end
FROM workspace_billing
WHERE workspace_id = $1::uuid;
