/* @name UpdateUserProfile */
-- Updates the editable profile fields: full_name, role_label, notification_prefs.
-- Email is intentionally NOT updatable via this query — changing email requires
-- a verification flow (Module 14) to prevent account hijacking.
-- Called inside the profile-update transaction alongside INSERT audit_log.
--
-- The service fetches the current row, merges the PATCH body, and passes the
-- complete merged values here, so this is always a full-field UPDATE
-- (not a COALESCE/CASE pattern).  Passing NULL for role_label explicitly
-- clears it.
--
-- Parameters:
--   $1  user_id            UUID
--   $2  full_name          TEXT
--   $3  role_label         TEXT | NULL
--   $4  notification_prefs JSONB
UPDATE users
SET
  full_name          = $2::text,
  role_label         = $3::text,
  notification_prefs = $4::jsonb,
  updated_at         = now()
WHERE id = $1::uuid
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
