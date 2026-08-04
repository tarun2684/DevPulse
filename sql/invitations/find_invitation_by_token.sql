/* @name FindInvitationByToken */
-- Lookup used during invitation acceptance.
-- Returns the full invitation row so the application can check:
--   - accepted_at IS NULL  (not already accepted)
--   - revoked_at IS NULL   (not revoked)
--   - expires_at > now()   (not expired)
--
-- Parameters:
--   $1  token_hash  TEXT  (SHA-256 of the raw token from the email link)
SELECT
  i.id,
  i.workspace_id,
  i.email,
  i.role,
  i.token_hash,
  i.expires_at,
  i.accepted_at,
  i.revoked_at,
  i.resent_at,
  i.resent_count,
  i.created_by,
  i.created_at
FROM invitations i
WHERE i.token_hash = $1::text;
