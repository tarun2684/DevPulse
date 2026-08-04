-- mark_webhook_error.sql
-- Stores the error message when a webhook handler throws.
-- The endpoint returns 500 so Stripe retries; the idempotency row is NOT
-- marked processed so the same stripe_event_id will be accepted again on
-- retry (the UNIQUE constraint blocks true replays, but a handler that threw
-- halfway through has processed_at = NULL, so the insert will conflict and
-- return no rows — callers must handle the "already recorded but not processed"
-- case by checking processed_at IS NULL vs error IS NOT NULL).
UPDATE stripe_webhook_events
SET    error = $2::text
WHERE  stripe_event_id = $1::text
  AND  processed_at IS NULL;
