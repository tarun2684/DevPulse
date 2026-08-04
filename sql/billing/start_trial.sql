-- start_trial.sql
-- Atomically starts a 14-day Growth trial for a workspace.
-- Called by BillingRepository.startTrial() inside a SERIALIZABLE transaction.
--
-- Preconditions enforced in the WHERE clause (idempotency-safe):
--   plan = 'free' AND trial_used = false
--
-- If the WHERE clause matches zero rows (plan != 'free' OR trial_used = true),
-- no update is performed and zero rows are returned — the caller treats this
-- as a precondition failure and throws TRIAL_ALREADY_USED or TRIAL_NOT_ELIGIBLE.
--
-- Parameters:
--   $1  workspace_id   UUID
--   $2  trial_ends_at  TIMESTAMPTZ  (now() + interval '14 days', computed by caller)
--
-- Returns: updated SubscriptionRow or nothing on precondition failure.

UPDATE workspace_billing SET
  plan                = 'growth',
  subscription_status = 'trialing',
  trial_ends_at       = $2::timestamptz,
  trial_used          = true,
  updated_at          = now()
WHERE workspace_id = $1::uuid
  AND plan         = 'free'
  AND trial_used   = false
RETURNING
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
  updated_at;
