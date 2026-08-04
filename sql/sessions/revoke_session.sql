/* @name RevokeSession */
-- Marks a single session as revoked.  Used by POST /auth/logout.
-- Also used by "revoke all other sessions" by calling with each
-- non-current session ID.
--
-- Parameters:
--   $1  session_id  UUID
--   $2  user_id     UUID  (scope guard — only the session owner can revoke)
UPDATE sessions
SET revoked_at = now()
WHERE id      = $1::uuid
  AND user_id = $2::uuid
  AND revoked_at IS NULL
RETURNING id, revoked_at;
