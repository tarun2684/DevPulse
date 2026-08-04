/* @name SelectProjectCommitVelocity */
/*
 * select_project_commit_velocity.sql
 * PRD §7.4 — Project KPI Dashboard: commit velocity chart.
 *
 * Returns one row per calendar day in [date_from, date_to], filling gaps
 * (days with no project_aggregates row) with 0 commits.
 * The service uses this to draw the daily bar chart.
 *
 * Reads ONLY from project_aggregates (period_type='daily') — never from
 * raw_events or normalized_events (Rules §10.3).
 *
 * EXPLAIN baseline: Index Scan on project_aggregates(project_id, period_type,
 * period_start). Left-join to generate_series fills missing days. < 2 ms for
 * 90-day range.
 *
 * @param $1::uuid  project_id
 * @param $2::date  date_from
 * @param $3::date  date_to
 */
WITH date_series AS (
  SELECT generate_series($2::date, $3::date, '1 day'::interval)::date AS d
)
SELECT
  ds.d::text                                           AS date,
  COALESCE(pa.total_commits, 0)::int                   AS commit_count
FROM date_series ds
LEFT JOIN project_aggregates pa
  ON pa.project_id  = $1::uuid
 AND pa.period_type = 'daily'
 AND pa.period_start = ds.d
ORDER BY ds.d ASC;
