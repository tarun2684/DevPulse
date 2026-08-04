-- Retrieve all preference rows for a user (across all notification types).
-- Rows only exist when the user has explicitly set preferences; types with
-- no row use the registry's default_email / default_in_app / default_push
-- defaults at the service layer.
--
-- $1::uuid = user_id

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
WHERE user_id = $1::uuid
ORDER BY notification_type;
