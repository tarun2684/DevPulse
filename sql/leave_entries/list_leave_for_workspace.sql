/* @name ListLeaveForWorkspace */
-- Returns all leave entries for a workspace, ordered by start_date descending
-- (most recent first).  Admin-level view.
-- Optionally filtered to a date range that overlaps with the leave period.
--
-- Filter semantics:
--   $2  from_date  NULL = no lower bound; DATE = only entries that end >= from_date
--   $3  to_date    NULL = no upper bound; DATE = only entries that start <= to_date
--
-- Parameters:
--   $1  workspace_id  UUID
--   $2  from_date     DATE | NULL
--   $3  to_date       DATE | NULL
SELECT id, membership_id, workspace_id, start_date, end_date, reason, logged_by, created_at
FROM leave_entries
WHERE workspace_id  = $1::uuid
  AND ($2::date IS NULL OR end_date   >= $2::date)
  AND ($3::date IS NULL OR start_date <= $3::date)
ORDER BY start_date DESC;
