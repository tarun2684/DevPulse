-- Module 9.2: Get the most recent weekly narrative for a developer.
-- $1 membership_id UUID
-- $2 workspace_id  UUID
SELECT
  wn.id,
  wn.membership_id,
  wn.workspace_id,
  wn.week_start,
  wn.narrative_text,
  wn.tone_passed,
  wn.confidence,
  wn.created_at,
  wn.updated_at
FROM weekly_narratives wn
WHERE wn.membership_id = $1
  AND wn.workspace_id  = $2
ORDER BY wn.week_start DESC
LIMIT 1;
