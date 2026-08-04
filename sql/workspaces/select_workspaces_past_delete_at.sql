-- select_workspaces_past_delete_at.sql
-- Hard-delete worker: find pending_delete workspaces whose grace window expired.
--
-- Parameters:
--   $1  batch_size  INT  — max rows to return per worker iteration
--
-- Returns workspace_id values only — worker loops and hard-deletes each one.

SELECT id
FROM   workspaces
WHERE  status    = 'pending_delete'
  AND  delete_at IS NOT NULL
  AND  delete_at <= now()
LIMIT  $1::int;
