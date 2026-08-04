-- Insert a new delivery attempt row in 'pending' status.
-- Called by each deliver.* worker before attempting delivery.
-- $1 notification_id  uuid
-- $2 channel          text  ('email' | 'in_app' | 'push')
INSERT INTO notification_deliveries (notification_id, channel, status)
VALUES ($1::uuid, $2::text, 'pending')
RETURNING
  id, notification_id, channel, status,
  attempted_at, delivered_at, error;
