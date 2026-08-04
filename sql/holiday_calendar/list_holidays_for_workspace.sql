/* @name ListHolidaysForWorkspace */
-- Returns all holidays for a workspace, optionally filtered to a specific
-- year and/or month.  Ordered chronologically.
--
-- The report engine and anomaly detection worker load the relevant month's
-- holidays once per batch rather than checking per-event.
--
-- Filter semantics:
--   $2  year_filter   NULL = all years; INTEGER = specific year
--   $3  month_filter  NULL = all months; INTEGER 1-12 = specific month
--                     (only meaningful when year_filter is also set)
--
-- Parameters:
--   $1  workspace_id   UUID
--   $2  year_filter    INTEGER | NULL
--   $3  month_filter   INTEGER | NULL
SELECT id, workspace_id, date, reason, created_by, created_at
FROM holiday_calendar
WHERE workspace_id = $1::uuid
  AND ($2::integer IS NULL OR EXTRACT(YEAR  FROM date) = $2::integer)
  AND ($3::integer IS NULL OR EXTRACT(MONTH FROM date) = $3::integer)
ORDER BY date ASC;
