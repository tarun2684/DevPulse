/* @name CheckIsHoliday */
-- Returns true when the given date is declared as a holiday for the workspace.
-- Used by the report engine (Phase 7) and anomaly detection worker (Phase 9)
-- to suppress reports and inactivity flags.
--
-- The caller MUST convert the UTC event timestamp to workspace local date
-- using the workspace's IANA timezone before calling this query (Rules §12.9).
-- Example (in TypeScript with luxon):
--   const localDate = DateTime.fromISO(utcTs).setZone(workspace.timezone).toISODate();
--   const isHoliday = await repo.checkIsHoliday(workspaceId, localDate);
--
-- Parameters:
--   $1  workspace_id  UUID
--   $2  date          DATE   (workspace local date, YYYY-MM-DD)
SELECT EXISTS (
  SELECT 1
  FROM holiday_calendar
  WHERE workspace_id = $1::uuid
    AND date         = $2::date
) AS is_holiday;
