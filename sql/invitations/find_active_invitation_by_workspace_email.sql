/* @name FindActiveInvitationByWorkspaceEmail */
-- Finds the most recent non-accepted, non-revoked invitation for a given
-- workspace + email combination.  Used by the consent resend flow to locate
-- the invitation ID before rotating its token.
--
-- Parameters:
--   $1  workspace_id  UUID
--   $2  email         CITEXT

SELECT
  id,
  workspace_id,
  email,
  role,
  expires_at,
  accepted_at,
  revoked_at,
  resent_count,
  resent_at,
  created_by,
  created_at
FROM invitations
WHERE workspace_id = $1::uuid
  AND email        = $2::citext
  AND accepted_at  IS NULL
  AND revoked_at   IS NULL
ORDER BY created_at DESC
LIMIT 1;
