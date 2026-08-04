-- delete_scheduled_export.sql
-- Hard-deletes a scheduled export, scoped to workspace.
-- $1  id            uuid
-- $2  workspace_id  uuid
DELETE FROM scheduled_exports
WHERE id           = $1::uuid
  AND workspace_id = $2::uuid
RETURNING id;
