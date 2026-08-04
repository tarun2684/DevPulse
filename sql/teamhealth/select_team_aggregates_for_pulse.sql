/* @name SelectTeamAggregatesForPulse */
/*
 * Fetches the 5 most-recent weekly team_aggregate rows for a workspace:
 *   - 1 row for the target week (period_start = $2)
 *   - up to 4 prior weekly rows (rolling-4-week baseline for activity_level)
 *
 * The worker needs the 4-week rolling mean of total_commits to normalise the
 * activity_level sub-score (PRD §15.1: "activity_level = commits this week /
 * 4-week rolling mean").  Fetching 5 rows at once avoids a second round-trip.
 *
 * $1 workspace_id UUID
 * $2 period_start  DATE  — Monday of the target (just-completed) ISO week
 *
 * Rows are ordered period_start DESC so index[0] is always the target week.
 * Caller must verify that index[0].period_start == $2 before proceeding; if
 * no data exists for the target week the worker skips and logs a warning.
 *
 * period_type = 'weekly' filter is essential — daily rows share the same
 * table and would skew the rolling average.
 */
SELECT
  period_start,
  total_commits,
  total_lines_changed,
  active_members_count,
  inactive_members_count,
  collaboration_density,
  avg_pr_cycle_time_seconds,
  pr_merge_rate,
  computed_at
FROM team_aggregates
WHERE workspace_id = $1::uuid
  AND period_type  = 'weekly'
  AND period_start <= $2::date
ORDER BY period_start DESC
LIMIT 5;
