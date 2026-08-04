-- find_trialing_expired.sql
-- Returns workspace_ids for trials that have expired WITHOUT a paid Stripe
-- subscription being created. The billing.trial_expiry_check worker calls this
-- hourly and downgrades each workspace to plan='free'.
--
-- A paid Stripe subscription is identified by stripe_subscription_id IS NOT NULL
-- AND subscription_status != 'trialing'. If the user upgraded during trial,
-- Stripe webhooks already transitioned status to 'active' — so status='trialing'
-- combined with a non-null stripe_subscription_id means the webhook hasn't fired
-- yet; the safe choice is to skip and let the webhook handle it.
-- We therefore only act when stripe_subscription_id IS NULL (no payment ever
-- set up) OR the webhook has not yet fired (we give those a 1-hour buffer).
--
-- Simpler and safer: skip any workspace whose stripe_subscription_id IS NOT NULL —
-- those are entirely webhook-owned. Only downgrade when there is no Stripe sub.
--
-- No parameters — returns up to 500 rows per run (batch guard).

SELECT workspace_id
FROM   workspace_billing
WHERE  subscription_status   = 'trialing'
  AND  trial_ends_at         < now()
  AND  stripe_subscription_id IS NULL
LIMIT  500;
