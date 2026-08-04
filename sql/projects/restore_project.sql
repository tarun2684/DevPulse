/* @name RestoreProject */
-- Restores a project from archived OR pending_delete → active.
-- Clears archived_at and delete_at.
-- Returns NULL if the project is already active (service throws appropriate error).
-- Called inside a transaction alongside audit_log.
--
-- Parameters:
--   $1  project_id    UUID
--   $2  workspace_id  UUID
UPDATE projects
SET
  status      = 'active',
  archived_at = NULL,
  delete_at   = NULL,
  updated_at  = now()
WHERE id           = $1::uuid
  AND workspace_id = $2::uuid
  AND status      IN ('archived', 'pending_delete')
RETURNING id, workspace_id, name, status, archived_at, delete_at, updated_at;
