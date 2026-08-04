/* @name FindLeaveEntryById */
-- Fetches a single leave entry scoped to the workspace.
--
-- Parameters:
--   $1  leave_id      UUID
--   $2  workspace_id  UUID
SELECT id, membership_id, workspace_id, start_date, end_date, reason, logged_by, created_at
FROM leave_entries
WHERE id           = $1::uuid
  AND workspace_id = $2::uuid;
