/* @name FindMembershipByGitHandle */
-- Reverse lookup: given a platform handle, return the membership it belongs to
-- within a workspace.  Case-insensitive match via LOWER().
-- Used by the ingestion pipeline (Phase 4) to attribute commits to members.
--
-- Parameters:
--   $1  workspace_id  UUID
--   $2  platform      TEXT  ('github' | 'gitlab')
--   $3  handle        TEXT  (git username from the commit author field)
SELECT
  gi.id               AS git_identity_id,
  gi.membership_id,
  gi.platform,
  gi.handle,
  gi.external_user_id,
  m.user_id,
  m.role
FROM git_identities gi
INNER JOIN memberships m ON m.id = gi.membership_id
WHERE gi.workspace_id = $1::uuid
  AND gi.platform     = $2::text
  AND LOWER(gi.handle) = LOWER($3::text)
  AND m.status        = 'active';
