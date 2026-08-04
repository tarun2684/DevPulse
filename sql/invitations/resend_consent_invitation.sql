/* @name ResendConsentInvitation */
-- Rotates the token on an existing, non-accepted, non-revoked invitation.
-- Called by POST /memberships/:id/resend-consent-invitation.
-- The new token hash and expiry come from application code (outside the tx).
--
-- Parameters:
--   $1  invitation_id   UUID    — the invitation to update
--   $2  new_token_hash  TEXT    — Argon2id hash of the newly generated raw token
--   $3  new_expires_at  TIMESTAMPTZ — now() + 72 hours (computed in service layer)
--
-- WHERE clause guards: only update when the invitation has not been accepted or
-- revoked. If zero rows are returned, the service raises CONSENT_RESEND_NOT_ELIGIBLE.

UPDATE invitations
SET
  token_hash   = $2::text,
  expires_at   = $3::timestamptz,
  resent_count = resent_count + 1,
  resent_at    = now()
WHERE id          = $1::uuid
  AND accepted_at IS NULL
  AND revoked_at  IS NULL
RETURNING
  id,
  workspace_id,
  email,
  role,
  expires_at,
  resent_count,
  resent_at,
  created_at;
