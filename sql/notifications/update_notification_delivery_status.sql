-- Transition a delivery row to its final status.
-- $1 id            uuid
-- $2 status        text  ('sent' | 'delivered' | 'failed' | 'bounced')
-- $3 delivered_at  timestamptz  (NULL for non-delivered statuses)
-- $4 error         text         (NULL on success)
UPDATE notification_deliveries
SET
  status       = $2::text,
  delivered_at = $3::timestamptz,
  error        = $4::text
WHERE id = $1::uuid
RETURNING
  id, notification_id, channel, status,
  attempted_at, delivered_at, error;
