-- select_daily_activity_chart.sql
--
-- Returns per-day commit counts over the requested date range for the
-- daily activity bar chart (PRD §9.1). Only days with activity are
-- returned — the service layer fills in zero-count days across the range.
--
-- Parameters:
--   $1 :: uuid — membership_id
--   $2 :: date — range_from (inclusive)
--   $3 :: date — range_to   (inclusive)
--
-- Rules §5.2.1 — positional bindings only.
-- Rules §5.2.6 — explicit column list.

SELECT
  date,
  total_commits AS commit_count
FROM dev_daily_aggregates
WHERE membership_id = $1::uuid
  AND date BETWEEN $2::date AND $3::date
ORDER BY date ASC
