-- select_daily_agg_for_goal.sql
-- Fetches aggregate values from dev_daily_aggregates for a goal's period window.
-- Used by the goal_progress worker to compute current_value for all kinds
-- except commit_context_score (which uses a separate query).
--
-- Returns one row with sums and active_day_count for the period.
--
-- $1  membership_id  UUID
-- $2  period_start   DATE
-- $3  period_end     DATE

SELECT
  COALESCE(SUM(total_commits),        0)::int   AS total_commits,
  COALESCE(SUM(reviews_submitted),    0)::int   AS total_reviews,
  COUNT(*) FILTER (
    WHERE total_commits > 0
  )::int                                         AS active_day_count
FROM   dev_daily_aggregates
WHERE  membership_id = $1::uuid
  AND  date         >= $2::date
  AND  date         <= $3::date;
