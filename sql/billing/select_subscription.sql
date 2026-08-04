-- select_subscription.sql
-- Returns the full subscription row for a workspace.
-- Used by BillingRepository.find() and BillingPlanResolver.resolvePlan().
--
-- Parameters:
--   $1  workspace_id  UUID
--
-- Returns NULL if no row exists — callers treat missing row as plan='free', status='active'.

SELECT
  workspace_id,
  plan,
  subscription_status              AS status,
  billing_interval,
  stripe_customer_id,
  stripe_subscription_id,
  trial_ends_at,
  trial_used,
  current_period_start,
  current_period_end,
  grace_until,
  canceled_at,
  created_at,
  updated_at
FROM workspace_billing
WHERE workspace_id = $1::uuid;
