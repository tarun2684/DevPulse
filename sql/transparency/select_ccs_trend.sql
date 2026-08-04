-- Returns daily score rows for the trailing N days (for sparkline).
-- $1 membership_id  uuid
-- $2 workspace_id   uuid
-- $3 from_date      date  (YYYY-MM-DD)
SELECT
  date::text AS score_date,
  score,
  consistency,
  depth,
  message_quality,
  review_participation,
  spread
FROM   commit_context_scores
WHERE  membership_id = $1::uuid
  AND  workspace_id  = $2::uuid
  AND  date         >= $3::date
ORDER  BY date ASC
