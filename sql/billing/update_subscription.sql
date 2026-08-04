-- update_subscription.sql
-- Updates a workspace's subscription after a Stripe webhook event
-- (Module 12.4 — invoice.paid, customer.subscription.updated, etc.).
-- Called by BillingRepository.update() inside a SERIALIZABLE transaction.
--
-- All columns are updated unconditionally from the Stripe event payload.
-- updated_at is bumped to now().
--
-- Parameters:
--   $1  workspace_id            UUID
--   $2  plan                    TEXT  ('free' | 'starter' | 'growth')
--   $3  subscription_status     TEXT  ('trialing' | 'active' | 'past_due' | 'canceled' | 'grace')
--   $4  billing_interval        TEXT  ('monthly' | 'annual') or NULL
--   $5  stripe_customer_id      TEXT or NULL
--   $6  stripe_subscription_id  TEXT or NULL
--   $7  trial_ends_at           TIMESTAMPTZ or NULL
--   $8  current_period_start    TIMESTAMPTZ or NULL
--   $9  current_period_end      TIMESTAMPTZ or NULL
--   $10 grace_until             TIMESTAMPTZ or NULL
--   $11 canceled_at             TIMESTAMPTZ or NULL
--
-- Returns the updated row or NULL if workspace_id not found.

UPDATE workspace_billing SET
  plan                   = $2,
  subscription_status    = $3,
  billing_interval       = $4,
  stripe_customer_id     = $5,
  stripe_subscription_id = $6,
  trial_ends_at          = $7,
  current_period_start   = $8,
  current_period_end     = $9,
  grace_until            = $10,
  canceled_at            = $11,
  updated_at             = now()
WHERE workspace_id = $1::uuid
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
