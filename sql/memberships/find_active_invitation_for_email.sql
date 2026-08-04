-- find_active_invitation_for_email.sql
-- Module 11.2: reinvite eligibility check.
--
-- Finds the most recent non-accepted, non-revoked invitation for a given
-- email in a workspace.  Returns NULL when no such invitation exists.
--
-- Reinvite is eligible when:
--   accepted_at IS NULL  (not yet accepted)
--   revoked_at  IS NULL  (not revoked)
--   expires_at  < now()  (token has expired — only reinvite expired tokens)
--
-- Parameters:
--   $1  workspace_id  UUID
--   $2  email         TEXT (compared case-insensitively via CITEXT column)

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
FROM  invitations
WHERE workspace_id = $1::uuid
  AND email       = $2::text       -- CITEXT column handles case-insensitivity
  AND accepted_at IS NULL
  AND revoked_at  IS NULL
ORDER BY created_at DESC
LIMIT 1;
