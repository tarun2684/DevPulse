/* @name SelectProjectInactiveDays */
/*
 * select_project_inactive_days.sql
 * PRD §7.4 — Project KPI Dashboard: inactive days count.
 *
 * Returns the count of calendar days in [date_from, date_to] where:
 *   - A project_aggregates 'daily' row EXISTS for that day AND total_commits = 0
 *     (the project was being tracked but had zero commits).
 *   - OR no project_aggregates row exists at all for that day
 *     (worker hasn't run, but the project was still live — treated as inactive).
 *
 * This matches PRD §7.4 "inactive days count (count of days with zero commits
 * in range)".
 *
 * Reads ONLY from project_aggregates (Rules §10.3).
 *
 * @param $1::uuid  project_id
 * @param $2::date  date_from
 * @param $3::date  date_to
 */
WITH date_series AS (
  SELECT generate_series($2::date, $3::date, '1 day'::interval)::date AS d
)
SELECT COUNT(*)::int AS inactive_days_count
FROM date_series ds
LEFT JOIN project_aggregates pa
  ON pa.project_id   = $1::uuid
 AND pa.period_type  = 'daily'
 AND pa.period_start = ds.d
WHERE pa.total_commits IS NULL   -- no row (LEFT JOIN miss)
   OR pa.total_commits = 0;
