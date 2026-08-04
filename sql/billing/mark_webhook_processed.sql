-- mark_webhook_processed.sql
-- Stamps processed_at after successful handler completion.
-- Called as the LAST step of a webhook handler (outside the business TX)
-- so that a handler crash before this point leaves processed_at = NULL,
-- allowing Stripe's retry to re-deliver and the idempotency row to be reused
-- once the handler completes successfully on retry.
UPDATE stripe_webhook_events
SET    processed_at = $2::timestamptz
WHERE  stripe_event_id = $1::text;
