-- All delivery rows for a given notification, ordered by attempted_at DESC.
-- Used by the admin GET .../notifications/:id/deliveries endpoint.
-- $1 notification_id  uuid
SELECT
  id, notification_id, channel, status,
  attempted_at, delivered_at, error
FROM notification_deliveries
WHERE notification_id = $1::uuid
ORDER BY attempted_at DESC;
