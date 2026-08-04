/* @name SelectProjectIntentRollup */
/*
 * select_project_intent_rollup.sql
 * PRD §7.4 — Project KPI Dashboard: commit intent distribution.
 *
 * Rolls up intent_distribution JSONB across all daily project_aggregates
 * rows in [date_from, date_to], summing counts per intent key.
 *
 * Returns a single JSONB object: { "feature": N, "bugfix": N, ... }.
 * The service normalises to the closed INTENT_KEYS set (same as §7.2).
 *
 * Reads ONLY from project_aggregates (Rules §10.3).
 *
 * @param $1::uuid  project_id
 * @param $2::date  date_from
 * @param $3::date  date_to
 */
WITH intent_pairs AS (
  SELECT kv.key, SUM(kv.value::bigint) AS total
  FROM project_aggregates pa,
       jsonb_each_text(COALESCE(pa.intent_distribution, '{}')) AS kv(key, value)
  WHERE pa.project_id   = $1::uuid
    AND pa.period_type  = 'daily'
    AND pa.period_start BETWEEN $2::date AND $3::date
  GROUP BY kv.key
)
SELECT
  COALESCE(
    jsonb_object_agg(key, total),
    '{}'::jsonb
  ) AS intent_distribution
FROM intent_pairs;
