-- select_commit_intent_breakdown.sql
--
-- Aggregates commit intent distribution over the requested range from
-- dev_daily_aggregates.intent_distribution (JSONB keyed by intent tag).
--
-- The six canonical intent tags are: feature, bugfix, refactor, test,
-- docs, chore.  Any unclassified commits land under "unclassified".
--
-- We extract each key using jsonb_path_query_first / json operator
-- and COALESCE to 0 for missing keys.  The total_commits column lets
-- the service compute percentage breakdowns without a second query.
--
-- Parameters:
--   $1 :: uuid — membership_id
--   $2 :: date — range_from (inclusive)
--   $3 :: date — range_to   (inclusive)
--
-- Rules §5.2.1 — positional bindings only.
-- Rules §5.2.7 — single CTE, no N+1.

SELECT
  COALESCE(SUM((intent_distribution->>'feature')::int),      0) AS feature,
  COALESCE(SUM((intent_distribution->>'bugfix')::int),       0) AS bugfix,
  COALESCE(SUM((intent_distribution->>'refactor')::int),     0) AS refactor,
  COALESCE(SUM((intent_distribution->>'test')::int),         0) AS test,
  COALESCE(SUM((intent_distribution->>'docs')::int),         0) AS docs,
  COALESCE(SUM((intent_distribution->>'chore')::int),        0) AS chore,
  COALESCE(SUM((intent_distribution->>'unclassified')::int), 0) AS unclassified,
  COALESCE(SUM(total_commits), 0)                               AS total_commits
FROM dev_daily_aggregates
WHERE membership_id = $1::uuid
  AND date BETWEEN $2::date AND $3::date
