-- select_dashboard_summary_cards.sql
--
-- Produces the four summary card values for GET /api/v1/me/dashboard:
--   commits_this_week    — total commits in the current ISO week (Monday-start)
--                          regardless of the requested date range, matching
--                          PRD §9.1 "commits this week" framing.
--   lines_changed        — total lines added + removed over the requested range.
--   current_streak       — streak_count from the most recent dev_weekly_aggregates
--                          row for this developer (covers cross-week streaks per
--                          Module 3.3 spec).
--
-- The commit_context_score with full sub-score breakdown is fetched by a
-- separate query (select_latest_commit_context_score.sql) so the two result
-- sets remain independently nullable and independently cached.
--
-- Parameters:
--   $1 :: uuid   — membership_id (derived from authenticated session, never
--                  from a request parameter — PRD §9 privacy model)
--   $2 :: date   — range_from  (inclusive, workspace-local date)
--   $3 :: date   — range_to    (inclusive, workspace-local date)
--
-- Rules §5.2.1  — positional bindings only.
-- Rules §5.2.7  — all reads in one CTE, no N+1.
-- Rules §5.2.6  — no SELECT *.

WITH
-- Sum lines_changed over the requested range from daily aggregates.
range_totals AS (
  SELECT
    COALESCE(SUM(lines_added), 0)   AS lines_added,
    COALESCE(SUM(lines_removed), 0) AS lines_removed,
    COALESCE(SUM(total_commits), 0) AS commits_in_range
  FROM dev_daily_aggregates
  WHERE membership_id = $1::uuid
    AND date BETWEEN $2::date AND $3::date
),

-- Commits in the current ISO week (Monday-start).
-- We compute week_start as Monday of the current week in the application
-- layer and pass it as $2/$3 when range = 'today' or as part of the window
-- for other ranges, but we always want the current-week count for the card.
-- We re-derive it here as date_trunc('week', CURRENT_DATE) which gives
-- Monday 00:00 in server time.  The workspace timezone correction is handled
-- by the application layer when setting $2/$3; this sub-query is intentionally
-- workspace-timezone-agnostic because CURRENT_DATE on the DB server may differ
-- by at most 1 day — acceptable for a "this week" summary card.
week_commits AS (
  SELECT COALESCE(SUM(total_commits), 0) AS commits_this_week
  FROM dev_daily_aggregates
  WHERE membership_id = $1::uuid
    AND date >= date_trunc('week', CURRENT_DATE)::date
),

-- Latest weekly aggregate for streak_count.
latest_week AS (
  SELECT streak_count
  FROM dev_weekly_aggregates
  WHERE membership_id = $1::uuid
  ORDER BY week_start DESC
  LIMIT 1
)

SELECT
  wc.commits_this_week,
  rt.lines_added,
  rt.lines_removed,
  (rt.lines_added + rt.lines_removed) AS lines_changed,
  rt.commits_in_range,
  COALESCE(lw.streak_count, 0)        AS current_streak
FROM range_totals   rt
CROSS JOIN week_commits wc
LEFT  JOIN latest_week  lw ON TRUE
