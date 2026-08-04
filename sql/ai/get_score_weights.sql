-- get_score_weights.sql
-- Returns the workspace's current score weights, or NULL when no row
-- exists yet (service layer falls back to defaults in that case).
--
-- Parameters:
--   $1  workspace_id  uuid

SELECT
  workspace_id,
  consistency_w,
  depth_w,
  message_quality_w,
  review_participation_w,
  spread_w,
  updated_at
FROM score_weights
WHERE workspace_id = $1::uuid;
