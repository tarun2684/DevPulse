DROP INDEX IF EXISTS commit_context_scores_workspace_date_idx;
DROP INDEX IF EXISTS commit_context_scores_membership_date_idx;
DROP TABLE IF EXISTS commit_context_scores;
DROP TABLE IF EXISTS score_weights;

-- Reverse the message_quality_cache expansion
ALTER TABLE message_quality_cache
  DROP COLUMN IF EXISTS quality_is_heuristic,
  DROP COLUMN IF EXISTS quality_confidence,
  DROP COLUMN IF EXISTS quality_score;

-- Remove the seeded message_quality prompt
DELETE FROM prompt_templates WHERE key = 'message_quality' AND version = 1;
