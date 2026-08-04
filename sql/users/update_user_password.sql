/* @name UpdateUserPassword */
-- Replaces the password hash for a user.
-- Called inside the password-change transaction alongside:
--   INSERT password_history (new hash), INSERT audit_log
-- The last-5-reuse check is done BEFORE this query in the service layer.
--
-- Parameters:
--   $1  user_id        UUID
--   $2  password_hash  TEXT  (Argon2id hash of the new password)
UPDATE users
SET
  password_hash = $2::text,
  updated_at    = now()
WHERE id = $1::uuid
RETURNING id, updated_at;
