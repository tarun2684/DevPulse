-- Extend a snapshot's expiry and increment the extension counter.
-- The WHERE clause guards against exceeding extended_count = 3 at the DB level.
-- Returns the updated row so the service can confirm the change applied.
--
-- $1  id              UUID
-- $2  workspace_id    UUID
-- $3  new_expires_at  TIMESTAMPTZ

UPDATE shareable_snapshots
SET
  expires_at     = $3::timestamptz,
  extended_count = extended_count + 1
WHERE id           = $1::uuid
  AND workspace_id = $2::uuid
  AND revoked_at   IS NULL
  AND extended_count < 3
RETURNING
  id,
  workspace_id,
  created_by_user_id,
  view_kind,
  scope,
  created_at,
  expires_at,
  extended_count,
  revoked_at,
  view_count,
  last_viewed_at;
