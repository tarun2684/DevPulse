/* @name InsertUser */
-- Inserts a new user row.
-- Called inside the registration transaction alongside:
--   INSERT session, INSERT password_history (if password), INSERT audit_log
--
-- password_hash is NULL for SSO-only registrations (pre-set at the application
-- layer; for SSO, $4 is NULL).
-- role_label and notification_prefs are optional at registration time;
-- the DB DEFAULT fills in notification_prefs when $6 is NULL.
--
-- Parameters:
--   $1  email              TEXT
--   $2  full_name          TEXT
--   $3  password_hash      TEXT | NULL
--   $4  sso_provider       TEXT | NULL   ('google' or NULL)
--   $5  role_label         TEXT | NULL
--   $6  notification_prefs JSONB | NULL  (NULL → DB DEFAULT applied)
INSERT INTO users (
  email,
  full_name,
  password_hash,
  sso_provider,
  role_label,
  notification_prefs
)
VALUES (
  $1::citext,
  $2::text,
  $3::text,
  $4::text,
  $5::text,
  COALESCE(
    $6::jsonb,
    '{"channels":["email","in_app"],"quiet_hours_enabled":false,"quiet_hours_start":null,"quiet_hours_end":null,"frequency":"immediate"}'::jsonb
  )
)
RETURNING
  id,
  email,
  full_name,
  role_label,
  notification_prefs,
  (password_hash IS NOT NULL) AS has_password,
  sso_provider,
  created_at,
  updated_at;
