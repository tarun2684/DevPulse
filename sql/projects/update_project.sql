/* @name UpdateProject */
-- Updates editable fields: name and description.
-- Only modifies active or archived projects (pending_delete is immutable).
-- Service checks name uniqueness before calling this (or catches 23505).
-- Called inside a transaction alongside audit_log.
--
-- Parameters:
--   $1  project_id    UUID
--   $2  workspace_id  UUID  (scope guard)
--   $3  name          TEXT
--   $4  description   TEXT | NULL
UPDATE projects
SET
  name        = $3::text,
  description = $4::text,
  updated_at  = now()
WHERE id           = $1::uuid
  AND workspace_id = $2::uuid
  AND status      != 'pending_delete'
RETURNING id, workspace_id, name, description, status, delete_at, archived_at, created_at, updated_at;
