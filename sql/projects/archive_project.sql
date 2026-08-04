/* @name ArchiveProject */
-- Moves a project from active → archived.
-- Archived projects stop collecting new events; historical data is retained.
-- Returns NULL if the project is not active (service throws appropriate error).
-- Called inside a transaction alongside audit_log.
--
-- Parameters:
--   $1  project_id    UUID
--   $2  workspace_id  UUID
UPDATE projects
SET
  status      = 'archived',
  archived_at = now(),
  updated_at  = now()
WHERE id           = $1::uuid
  AND workspace_id = $2::uuid
  AND status       = 'active'
RETURNING id, workspace_id, name, status, archived_at, updated_at;
