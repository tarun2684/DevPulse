-- Module 9.6 worker: Aggregate commit intent distribution over the last 90 days
-- from dev_weekly_aggregates for use in skill profile computation.
-- Returns one row per intent tag (only tags with non-zero counts).
-- $1 membership_id UUID
-- $2 workspace_id  UUID
-- $3 since_date    DATE  (90 days ago, supplied by worker)
SELECT
  -- dev_weekly_aggregates stores intent_distribution as JSONB; expand to rows.
  kv.key   AS intent_tag,
  SUM((kv.value)::INT) AS total_count
FROM dev_weekly_aggregates dwa
CROSS JOIN LATERAL jsonb_each_text(dwa.intent_distribution) AS kv
WHERE dwa.membership_id = $1
  AND dwa.workspace_id  = $2
  AND dwa.week_start   >= $3::date
GROUP BY kv.key
ORDER BY total_count DESC;
