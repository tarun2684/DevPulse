/* @name FindUserById */
-- Fetches the full user profile by UUID.
-- Used by AuthGuard to hydrate req.user after session verification and by
-- GET /auth/me to return the profile.
-- Does NOT include password_hash — that column is never returned to the API.
--
-- Parameters:
--   $1  user_id  UUID
SELECT
  id,
  email,
  full_name,
  role_label,
  notification_prefs,
  -- has_password is derived so the client knows whether a password is set
  -- without ever receiving the hash itself.
  (password_hash IS NOT NULL) AS has_password,
  sso_provider,
  (totp_secret_enc IS NOT NULL) AS totp_enabled,
  created_at,
  updated_at
FROM users
WHERE id = $1::uuid;
