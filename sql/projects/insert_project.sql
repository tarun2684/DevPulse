/* @name InsertProject */
-- Creates a new project in the workspace.
-- The UNIQUE index on (workspace_id, LOWER(name)) WHERE status != 'pending_delete'
-- prevents duplicate names; a Postgres 23505 error is caught and mapped to
-- PROJECT_NAME_CONFLICT in the service.
-- Called inside a transaction alongside the audit_log write.
--
-- Parameters:
--   $1  workspace_id  UUID
--   $2  name          TEXT
--   $3  description   TEXT | NULL
INSERT INTO projects (workspace_id, name, description)
VALUES ($1::uuid, $2::text, $3::text)
RETURNING id, workspace_id, name, description, status, delete_at, archived_at, created_at, updated_at;
