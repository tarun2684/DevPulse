-- Single (user, notification_type) preference lookup.
-- Returns NULL when no explicit row exists; service falls back to registry defaults.
--
-- $1::uuid = user_id
-- $2::text = notification_type

SELECT
  user_id,
  notification_type,
  email_enabled,
  in_app_enabled,
  push_enabled,
  frequency,
  quiet_hours_start::text AS quiet_hours_start,
  quiet_hours_end::text   AS quiet_hours_end,
  timezone,
  created_at,
  updated_at
FROM notification_preferences
WHERE user_id           = $1::uuid
  AND notification_type = $2::text;
