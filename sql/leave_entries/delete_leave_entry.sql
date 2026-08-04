/* @name DeleteLeaveEntry */
-- Removes a leave entry.
-- workspace_id scope guard prevents cross-workspace deletion.
-- Returns the deleted row for the audit_log entry.
-- Called inside a transaction alongside the audit_log write.
--
-- Parameters:
--   $1  leave_id      UUID
--   $2  workspace_id  UUID
DELETE FROM leave_entries
WHERE id           = $1::uuid
  AND workspace_id = $2::uuid
RETURNING id, membership_id, workspace_id, start_date, end_date, reason, logged_by, created_at;
