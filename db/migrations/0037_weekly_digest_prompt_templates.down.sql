-- =============================================================================
-- 0037_weekly_digest_prompt_templates.down.sql
-- Reverses 0037_weekly_digest_prompt_templates.up.sql
-- =============================================================================

DELETE FROM prompt_templates
WHERE key IN (
  'weekly_narrative_developer',
  'weekly_narrative_basic',
  'weekly_team_summary'
)
AND version = 1;
