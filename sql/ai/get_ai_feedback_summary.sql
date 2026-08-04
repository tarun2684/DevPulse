-- get_ai_feedback_summary.sql
-- Returns insight feedback aggregates for a workspace, grouped by
-- prompt_key and prompt_version — consumed by the admin AI feedback
-- summary endpoint (PRD §4.8 / §11.6).
--
-- Uses the prompt_version_accuracy view created by migration 0026.
-- No individual developer data is exposed (counts only) — no ConsentGuard.
--
-- The overall summary row (prompt_key IS NULL, prompt_version IS NULL) is
-- the workspace-wide aggregate; per-key rows allow prompt-tuning analysis.
--
-- Parameters:
--   $1  workspace_id  uuid

SELECT
  workspace_id,
  prompt_key,
  prompt_version,
  total_insights,
  feedback_count,
  accurate_count,
  inaccurate_count,
  accuracy_rate
FROM prompt_version_accuracy
WHERE workspace_id = $1::uuid
ORDER BY prompt_key ASC NULLS LAST, prompt_version ASC NULLS LAST;
