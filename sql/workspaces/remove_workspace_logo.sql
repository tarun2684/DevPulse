/* @name RemoveWorkspaceLogo */
-- Clears logo_url and logo_storage_key.
-- Called inside the transaction; the actual S3 object deletion happens
-- AFTER the transaction commits (Rules §5.4.3).
-- Returns the old storage_key so the caller can schedule the S3 deletion.
--
-- Parameters:
--   $1  workspace_id  UUID
UPDATE workspaces
SET
  logo_url         = NULL,
  logo_storage_key = NULL,
  updated_at       = now()
WHERE id         = $1::uuid
  AND deleted_at IS NULL
RETURNING
  id,
  logo_url,
  logo_storage_key,  -- will be NULL after update; returned for the RETURNING shape
  updated_at;
