-- refresh_invitation_token.sql
-- Module 11.2: POST /memberships/:id/reinvite — refresh an expired invitation token.
--
-- Updates the existing invitation row with a new hashed token and expiry.
-- Increments resent_count and records resent_at.
-- Only operates on non-accepted, non-revoked rows.
--
-- Parameters:
--   $1  invitation_id   UUID
--   $2  new_token_hash  TEXT  (Argon2id hash of the raw token)
--   $3  new_expires_at  TIMESTAMPTZ  (now() + 72 hours, computed by caller)

UPDATE invitations
SET
  token_hash   = $2::text,
  expires_at   = $3::timestamptz,
  resent_at    = now(),
  resent_count = resent_count + 1
WHERE  id          = $1::uuid
  AND  accepted_at IS NULL
  AND  revoked_at  IS NULL
RETURNING
  id,
  workspace_id,
  email,
  role,
  expires_at,
  resent_count,
  resent_at;
