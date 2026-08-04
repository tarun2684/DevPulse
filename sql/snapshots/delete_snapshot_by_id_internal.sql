-- Internal hard-delete used by the cleanup worker (no workspace scope check).
-- $1  id  UUID

DELETE FROM shareable_snapshots
WHERE id = $1::uuid;
