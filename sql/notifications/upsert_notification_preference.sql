-- Upsert a single (user, notification_type) preference row.
-- ON CONFLICT updates all user-settable columns so a PATCH replaces the
-- full preference for that type atomically.
-- quiet_hours_start/end are nullable — pass NULL to clear them.
-- timezone is nullable — pass NULL to revert to workspace timezone inheritance.
--
-- $1::uuid    = user_id
-- $2::text    = notification_type
-- $3::boolean = email_enabled
-- $4::boolean = in_app_enabled
-- $5::boolean = push_enabled
-- $6::text    = frequency  ('immediate' | 'batched')
-- $7::time    = quiet_hours_start  (nullable)
-- $8::time    = quiet_hours_end    (nullable)
-- $9::text    = timezone           (nullable IANA zone name)

INSERT INTO notification_preferences (
  user_id,
  notification_type,
  email_enabled,
  in_app_enabled,
  push_enabled,
  frequency,
  quiet_hours_start,
  quiet_hours_end,
  timezone
)
VALUES (
  $1::uuid,
  $2::text,
  $3::boolean,
  $4::boolean,
  $5::boolean,
  $6::text,
  $7::time,
  $8::time,
  $9::text
)
ON CONFLICT (user_id, notification_type)
DO UPDATE SET
  email_enabled     = EXCLUDED.email_enabled,
  in_app_enabled    = EXCLUDED.in_app_enabled,
  push_enabled      = EXCLUDED.push_enabled,
  frequency         = EXCLUDED.frequency,
  quiet_hours_start = EXCLUDED.quiet_hours_start,
  quiet_hours_end   = EXCLUDED.quiet_hours_end,
  timezone          = EXCLUDED.timezone,
  updated_at        = now()
RETURNING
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
  updated_at;
