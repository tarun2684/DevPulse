/* @name SelectBusFactorTrend */
/*
 * select_bus_factor_trend.sql
 * PRD §7.2 — Bus factor trend: one data point per day in the range.
 *
 * Returns one row per daily team_aggregates row in [date_from, date_to].
 * The caller maps these to a time-series array for the trend chart.
 *
 * Only 'daily' period_type rows are returned. Missing days (no team_aggregates
 * row for that date) are NOT filled in — the service layer fills gaps with
 * null in the trend array.
 *
 * EXPLAIN baseline: Index Scan on team_aggregates_workspace_period_idx (~90 rows
 * for a 90-day range). Estimated: < 1 ms.
 *
 * @param $1::uuid  workspace_id
 * @param $2::date  date_from
 * @param $3::date  date_to
 */
SELECT
  ta.period_start   AS date,
  ta.bus_factor
FROM team_aggregates ta
WHERE ta.workspace_id = $1::uuid
  AND ta.period_type  = 'daily'
  AND ta.period_start BETWEEN $2::date AND $3::date
ORDER BY ta.period_start ASC;
