/* @name UpdateWorkspaceLogo */
-- Sets a new logo_url and logo_storage_key atomically.
-- Called AFTER the S3 upload succeeds and BEFORE the old key is deleted,
-- inside the same application transaction (Rules §5.4.3 — no I/O inside tx:
-- the S3 write is done before the transaction opens; the old-key deletion
-- happens after the transaction commits).
--
-- Parameters:
--   $1  workspace_id      UUID
--   $2  logo_url          TEXT   (public CDN URL)
--   $3  logo_storage_key  TEXT   (object store key, e.g. 'workspaces/uuid/logo-ts.png')
UPDATE workspaces
SET
  logo_url          = $2::text,
  logo_storage_key  = $3::text,
  updated_at        = now()
WHERE id         = $1::uuid
  AND deleted_at IS NULL
RETURNING
  id,
  slug,
  name,
  logo_url,
  logo_storage_key,
  updated_at;
