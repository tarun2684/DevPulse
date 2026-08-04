/* @name FindInvitationById */
-- Lookup by invitation UUID.  Used for revoke and resend operations where
-- the admin knows the invitation ID (not the raw token).
--
-- Parameters:
--   $1  id            UUID
--   $2  workspace_id  UUID  (scoped to prevent cross-workspace access)
SELECT
  i.id,
  i.workspace_id,
  i.email,
  i.role,
  i.expires_at,
  i.accepted_at,
  i.revoked_at,
  i.resent_at,
  i.resent_count,
  i.created_by,
  i.created_at
FROM invitations i
WHERE i.id           = $1::uuid
  AND i.workspace_id = $2::uuid;
