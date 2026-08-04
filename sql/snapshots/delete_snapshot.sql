-- Hard-delete a snapshot by id, scoped to workspace.
-- Audit trail is preserved in audit_log (written before this DELETE).
-- $1  id            UUID
-- $2  workspace_id  UUID

DELETE FROM shareable_snapshots
WHERE id           = $1::uuid
  AND workspace_id = $2::uuid
RETURNING id;
