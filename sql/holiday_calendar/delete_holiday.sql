/* @name DeleteHoliday */
-- Removes a holiday entry.
-- workspace_id scope guard prevents cross-workspace deletion.
-- Returns the deleted row so the service can write an audit event.
-- Called inside a transaction alongside the audit_log write.
--
-- Parameters:
--   $1  holiday_id    UUID
--   $2  workspace_id  UUID
DELETE FROM holiday_calendar
WHERE id           = $1::uuid
  AND workspace_id = $2::uuid
RETURNING id, workspace_id, date, reason, created_by, created_at;
