-- Register a mobile push token for a user.
-- ON CONFLICT (user_id, token) updates last_used_at and device_label so
-- re-registration on each app launch is idempotent (Rules §8.5.2).
--
-- $1::uuid  = user_id
-- $2::text  = platform  ('fcm_android' | 'apns_ios' | 'fcm_ios')
-- $3::text  = token
-- $4::text  = device_label (nullable)

INSERT INTO push_tokens (user_id, platform, token, device_label, last_used_at)
VALUES ($1::uuid, $2::text, $3::text, $4::text, now())
ON CONFLICT (user_id, token)
DO UPDATE SET
  platform     = EXCLUDED.platform,
  device_label = EXCLUDED.device_label,
  last_used_at = now()
RETURNING
  id,
  user_id,
  platform,
  token,
  device_label,
  created_at,
  last_used_at;
