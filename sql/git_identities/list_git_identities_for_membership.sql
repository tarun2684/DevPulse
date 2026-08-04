/* @name ListGitIdentitiesForMembership */
-- Returns all git handles linked to a workspace member, ordered by
-- platform then handle for stable display in the UI.
--
-- Parameters:
--   $1  membership_id  UUID
--   $2  workspace_id   UUID  (scope guard)
SELECT
  id,
  workspace_id,
  membership_id,
  platform,
  handle,
  external_user_id,
  created_at
FROM git_identities
WHERE membership_id = $1::uuid
  AND workspace_id  = $2::uuid
ORDER BY platform, handle ASC;
