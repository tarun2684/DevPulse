/* @name ListLeaveForMembership */
-- Returns all leave entries for a specific membership.
-- Used by the developer's personal view and by admin member management.
-- workspace_id scope guard prevents cross-workspace access.
--
-- Parameters:
--   $1  membership_id  UUID
--   $2  workspace_id   UUID  (scope guard)
SELECT id, membership_id, workspace_id, start_date, end_date, reason, logged_by, created_at
FROM leave_entries
WHERE membership_id = $1::uuid
  AND workspace_id  = $2::uuid
ORDER BY start_date DESC;
