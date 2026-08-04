-- Increment view_count and set last_viewed_at for a snapshot.
-- Called every time the public GET /snapshots/:token endpoint is accessed.
-- $1  id  UUID

UPDATE shareable_snapshots
SET
  view_count     = view_count + 1,
  last_viewed_at = now()
WHERE id = $1::uuid;
