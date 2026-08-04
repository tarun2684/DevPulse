-- select_most_active_project_and_busiest_day.sql
--
-- Returns most_active_project_id and busiest_day for the requested range
-- (PRD §9.1).
--
-- most_active_project_id — the project that appeared most often as
--   most_active_project_id in dev_weekly_aggregates rows whose week_start
--   falls within the range.  We use the weekly aggregate's most_active_project_id
--   to avoid re-deriving from raw events.
--
-- busiest_day — the calendar date in the range with the highest total_commits
--   in dev_daily_aggregates.  Ties broken by date DESC (most recent wins).
--
-- Parameters:
--   $1 :: uuid — membership_id
--   $2 :: date — range_from (inclusive)
--   $3 :: date — range_to   (inclusive)
--
-- Rules §5.2.1 — positional bindings only.
-- Rules §5.2.7 — CTEs combine all reads into one round-trip.

WITH
busiest AS (
  SELECT date
  FROM dev_daily_aggregates
  WHERE membership_id = $1::uuid
    AND date BETWEEN $2::date AND $3::date
    AND total_commits > 0
  ORDER BY total_commits DESC, date DESC
  LIMIT 1
),

top_project AS (
  SELECT most_active_project_id
  FROM dev_weekly_aggregates
  WHERE membership_id = $1::uuid
    AND week_start    BETWEEN $2::date AND $3::date
    AND most_active_project_id IS NOT NULL
  GROUP BY most_active_project_id
  ORDER BY COUNT(*) DESC
  LIMIT 1
)

SELECT
  b.date                      AS busiest_day,
  tp.most_active_project_id
FROM (SELECT 1 AS key) dummy
LEFT JOIN busiest    b  ON TRUE
LEFT JOIN top_project tp ON TRUE
