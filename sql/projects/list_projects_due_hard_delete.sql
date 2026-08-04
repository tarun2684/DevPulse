/* @name ListProjectsDueHardDelete */
-- Returns projects whose 30-day grace period has expired.
-- Used by the projects.hard_delete background worker to find candidates for
-- permanent deletion.  Processed in batches to avoid holding long-running
-- transactions (Rules §5.4.4).
-- Ordered by delete_at ascending so the oldest pending deletes are processed
-- first.
--
-- Parameters:
--   $1  batch_limit  INTEGER  (pass 50 from the worker)
SELECT id, workspace_id, name, delete_at
FROM projects
WHERE status    = 'pending_delete'
  AND delete_at < now()
ORDER BY delete_at ASC
LIMIT $1::integer;
