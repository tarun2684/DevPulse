/* @name FindUserByEmail */
-- Fetches a user by email for authentication and invitation-acceptance flows.
-- CITEXT comparison is case-insensitive; normalisation happens at the DB level.
-- Includes password_hash for credential verification ONLY — callers must never
-- forward this field to any API response.
--
-- Parameters:
--   $1  email  TEXT  (compared case-insensitively via CITEXT)
SELECT
  id,
  email,
  full_name,
  role_label,
  notification_prefs,
  password_hash,
  sso_provider,
  (totp_secret_enc IS NOT NULL) AS totp_enabled,
  created_at,
  updated_at
FROM users
WHERE email = $1::citext;
