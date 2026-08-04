-- List all registered push token rows for a user (device management).
-- No pagination needed — a user is unlikely to have more than a handful of devices.
-- Token value is returned for device management UI (the client uses it to de-register).

SELECT
  id,
  user_id,
  platform,
  token,
  device_label,
  created_at,
  last_used_at
FROM push_tokens
WHERE user_id = $1::uuid
ORDER BY created_at DESC;
