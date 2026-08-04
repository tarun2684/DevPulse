/* @name RevokeInvitation */
-- Admin revokes a pending invitation.
-- Only affects rows that have not yet been accepted or already revoked.
-- Called inside a transaction with the audit_log write.
--
-- Parameters:
--   $1  id            UUID
--   $2  workspace_id  UUID  (scoped to prevent cross-workspace access)
UPDATE invitations
SET revoked_at = now()
WHERE id           = $1::uuid
  AND workspace_id = $2::uuid
  AND accepted_at  IS NULL
  AND revoked_at   IS NULL
RETURNING
  id,
  workspace_id,
  email,
  role,
  revoked_at;
