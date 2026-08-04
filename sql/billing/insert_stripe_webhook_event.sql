-- insert_stripe_webhook_event.sql
-- Idempotency insert for Stripe webhook events.
-- ON CONFLICT DO NOTHING: if the stripe_event_id already exists, this is a
-- replay — the handler must check rows_affected and return 200 immediately.
-- Rules §8.5.2: webhook receivers are idempotent on the platform's event ID.
INSERT INTO stripe_webhook_events (
  stripe_event_id,
  event_type,
  received_at
)
VALUES (
  $1::text,        -- stripe_event_id
  $2::text,        -- event_type
  $3::timestamptz  -- received_at
)
ON CONFLICT (stripe_event_id) DO NOTHING
RETURNING id;
