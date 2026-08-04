-- Returns the most recent commit_context_scores row for the membership.
-- $1 membership_id  uuid
-- $2 workspace_id   uuid
SELECT
  ccs.date::text         AS score_date,
  ccs.score,
  ccs.consistency,
  ccs.depth,
  ccs.message_quality,
  ccs.review_participation,
  ccs.spread,
  ccs.weights_used,
  ccs.trend_7d,
  ccs.trend_30d,
  ccs.computed_at
FROM   commit_context_scores ccs
WHERE  ccs.membership_id = $1::uuid
  AND  ccs.workspace_id  = $2::uuid
ORDER  BY ccs.date DESC
LIMIT  1
