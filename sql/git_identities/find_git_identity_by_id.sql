/* @name FindGitIdentityById */
-- Fetches a single git identity, scoped to the workspace.
--
-- Parameters:
--   $1  git_identity_id  UUID
--   $2  workspace_id     UUID
SELECT
  id,
  workspace_id,
  membership_id,
  platform,
  handle,
  external_user_id,
  created_at
FROM git_identities
WHERE id           = $1::uuid
  AND workspace_id = $2::uuid;
