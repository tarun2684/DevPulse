/* @name SoftDeleteWorkspace */
-- Marks a workspace as deleted by setting deleted_at = now().
-- The workspace row and all FK-linked data are retained for data-export
-- and audit purposes.  A hard-delete cleanup job (Phase 15) may purge
-- the data after the retention window expires.
--
-- Idempotent: if already deleted, the WHERE clause excludes it, returning
-- zero rows — the service treats this as WORKSPACE_NOT_FOUND.
--
-- Parameters:
--   $1  workspace_id  UUID
UPDATE workspaces
SET deleted_at = now(),
    updated_at = now()
WHERE id         = $1::uuid
  AND deleted_at IS NULL
RETURNING
  id,
  slug,
  name,
  deleted_at;
