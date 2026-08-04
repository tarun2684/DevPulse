-- select_daily_commit_windows.sql
-- Returns one row per (membership_id, date) for the given workspace and date range,
-- containing first/last commit timestamps. Used by #detectPatterns in the weekly
-- digest service to identify late-night and every-weekend commit patterns.
--
-- Parameters:
--   $1 :: uuid[]  — membership_ids to check
--   $2 :: date    — week_start (inclusive)
--   $3 :: date    — digest_date (inclusive)
--
-- Returns rows only for dates where there was at least one commit.

SELECT
  author_membership_id                       AS membership_id,
  occurred_local_date::text                  AS commit_date,
  MIN(occurred_at)                           AS first_commit_at,
  MAX(occurred_at)                           AS last_commit_at,
  EXTRACT(DOW FROM occurred_local_date)::int AS day_of_week
  -- day_of_week: 0=Sunday, 1=Monday, ..., 6=Saturday
FROM normalized_events
WHERE
  author_membership_id = ANY($1::uuid[])
  AND occurred_local_date >= $2::date
  AND occurred_local_date <= $3::date
  AND event_type IN ('push', 'commit')
GROUP BY
  author_membership_id,
  occurred_local_date
ORDER BY
  author_membership_id,
  occurred_local_date;
