-- set_workspace_pending_delete.sql
-- Module 11.1 delete flow step 2: transition workspace to pending_delete state.
--
-- Called inside the delete transaction AFTER the export job is enqueued.
--
-- Parameters:
--   $1  workspace_id   UUID
--   $2  grace_interval TEXT  — e.g. '7 days' (passed by service, not hardcoded)
--
-- Sets:
--   status   = 'pending_delete'
--   delete_at = now() + $2::interval
--   deleted_at = now()  (soft-delete for query filtering — consistent with
--                        existing WHERE deleted_at IS NULL guards)
--   updated_at = now()
--
-- Returns the updated row for audit logging.

UPDATE workspaces
SET
  status     = 'pending_delete',
  delete_at  = now() + $2::interval,
  deleted_at = now(),
  updated_at = now()
WHERE id         = $1::uuid
  AND deleted_at IS NULL
  AND status     = 'active'
RETURNING
  id, slug, name, status, delete_at, deleted_at, updated_at;
