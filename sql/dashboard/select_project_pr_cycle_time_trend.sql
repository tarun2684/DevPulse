/* @name SelectProjectPrCycleTimeTrend */
/*
 * select_project_pr_cycle_time_trend.sql
 * PRD §7.4 — Project KPI Dashboard: PR cycle time trend.
 *
 * Returns one row per calendar day in range, with the pre-computed
 * avg_pr_cycle_time_seconds from project_aggregates (period_type='daily').
 * Days with no aggregate row (no PRs merged) appear as null.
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
SELECT
  ds.d::text                               AS date,
  pa.avg_pr_cycle_time_seconds             AS avg_cycle_time_seconds
FROM date_series ds
LEFT JOIN project_aggregates pa
  ON pa.project_id   = $1::uuid
 AND pa.period_type  = 'daily'
 AND pa.period_start = ds.d
ORDER BY ds.d ASC;
