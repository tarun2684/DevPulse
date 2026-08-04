-- Find snapshot rows eligible for hard deletion by the cleanup worker.
-- Deletes rows that expired more than 30 days ago (grace window) OR that were
-- revoked more than 30 days ago — whichever condition is met first.
-- Limit 500 per run to bound transaction size.

SELECT id
FROM shareable_snapshots
WHERE
  (expires_at < now() - INTERVAL '30 days')
  OR (revoked_at IS NOT NULL AND revoked_at < now() - INTERVAL '30 days')
ORDER BY LEAST(expires_at, COALESCE(revoked_at, expires_at)) ASC
LIMIT 500;
