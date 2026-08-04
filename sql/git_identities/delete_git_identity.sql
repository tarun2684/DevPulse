/* @name DeleteGitIdentity */
-- Removes a git handle link.
-- Returns the deleted row so the service can write an audit event containing
-- the platform and handle that was unlinked.
-- Called inside a transaction alongside the audit_log write.
--
-- Parameters:
--   $1  git_identity_id  UUID
--   $2  workspace_id     UUID  (scope guard)
DELETE FROM git_identities
WHERE id           = $1::uuid
  AND workspace_id = $2::uuid
RETURNING id, workspace_id, membership_id, platform, handle, external_user_id, created_at;
