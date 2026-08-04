/* @name FindActiveSessionByToken */
-- Looks up a session by its token hash and validates it is still active.
-- Returns NULL when:
--   - token_hash does not match any row
--   - session is revoked (revoked_at IS NOT NULL)
--   - session has expired (expires_at < now())
-- All three cases are treated as UNAUTHENTICATED by the AuthGuard.
--
-- Parameters:
--   $1  token_hash  TEXT  (SHA-256 hex of the raw token from the request)
SELECT
  s.id,
  s.user_id,
  s.expires_at,
  s.last_active,
  s.device_label,
  s.ip,
  s.user_agent,
  s.created_at
FROM sessions s
WHERE s.token_hash = $1::text
  AND s.revoked_at IS NULL
  AND s.expires_at  > now();
