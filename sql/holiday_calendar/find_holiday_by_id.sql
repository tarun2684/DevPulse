/* @name FindHolidayById */
-- Fetches a single holiday entry scoped to the workspace.
--
-- Parameters:
--   $1  holiday_id    UUID
--   $2  workspace_id  UUID
SELECT id, workspace_id, date, reason, created_by, created_at
FROM holiday_calendar
WHERE id           = $1::uuid
  AND workspace_id = $2::uuid;
