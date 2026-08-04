-- Revoke a snapshot, making its token immediately unusable.
-- Idempotent: re-revoking a revoked snapshot is a no-op (WHERE revoked_at IS NULL
-- prevents double-writes; the first revocation timestamp is preserved).
-- RETURNING is used so the service can confirm the row was found.
--
-- $1  id            UUID
-- $2  workspace_id  UUID

UPDATE shareable_snapshots
SET revoked_at = now()
WHERE id           = $1::uuid
  AND workspace_id = $2::uuid
  AND revoked_at   IS NULL
RETURNING id, revoked_at;
