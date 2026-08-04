-- find_workspace_by_stripe_customer.sql
-- Resolves workspace_id from Stripe's customer ID.
-- Used by webhook handlers that receive stripe_customer_id from Stripe event
-- objects (e.g. customer.subscription.created / updated / deleted, invoice.*).
-- Returns null if no match — handlers treat this as a stale/orphaned event
-- and mark it processed without side effects.
SELECT workspace_id
FROM workspace_billing
WHERE stripe_customer_id = $1::text
LIMIT 1;
