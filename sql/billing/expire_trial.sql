-- expire_trial.sql
-- Downgrades a single workspace from trial to free plan after trial expiry.
-- Called by TrialService.expireOneTrial() inside a SERIALIZABLE transaction.
--
-- Precondition: subscription_status = 'trialing' AND trial_ends_at < now()
-- AND stripe_subscription_id IS NULL — re-checked in WHERE to avoid races.
--
-- trial_used remains true (prevents re-trial).
-- trial_ends_at is kept as-is (historical reference per PRD §12.2).
-- grace_until = NULL (no grace period on free-trial expiry).
--
-- Parameters:
--   $1  workspace_id  UUID

UPDATE workspace_billing SET
  plan                = 'free',
  subscription_status = 'active',
  billing_interval    = NULL,
  grace_until         = NULL,
  updated_at          = now()
WHERE workspace_id          = $1::uuid
  AND subscription_status   = 'trialing'
  AND trial_ends_at         < now()
  AND stripe_subscription_id IS NULL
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
