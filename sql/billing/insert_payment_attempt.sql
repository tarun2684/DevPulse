-- insert_payment_attempt.sql
-- Records a single payment attempt outcome from invoice.payment_failed or
-- invoice.paid webhook. stripe_event_id UNIQUE constraint + ON CONFLICT DO NOTHING
-- makes replays safe; idempotency is also enforced at stripe_webhook_events layer.
INSERT INTO payment_attempts (
  workspace_id,
  stripe_event_id,
  attempt_number,
  outcome,
  error_message,
  attempted_at
)
VALUES (
  $1::uuid,     -- workspace_id
  $2::text,     -- stripe_event_id
  $3::smallint, -- attempt_number
  $4::text,     -- outcome: 'success' | 'failed' | 'requires_action'
  $5::text,     -- error_message (nullable)
  $6::timestamptz -- attempted_at
)
ON CONFLICT (stripe_event_id) DO NOTHING
RETURNING
  id,
  workspace_id,
  stripe_event_id,
  attempt_number,
  outcome,
  error_message,
  attempted_at;
