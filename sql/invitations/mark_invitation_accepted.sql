/* @name MarkInvitationAccepted */
-- Stamps accepted_at on the invitation row.
-- Called inside the acceptance transaction alongside membership + consent_state
-- inserts and the audit_log write (Rules §4.7.1).
--
-- Parameters:
--   $1  id  UUID
UPDATE invitations
SET accepted_at = now()
WHERE id          = $1::uuid
  AND accepted_at IS NULL
  AND revoked_at  IS NULL
  AND expires_at  > now()
RETURNING
  id,
  workspace_id,
  email,
  role,
  accepted_at;
