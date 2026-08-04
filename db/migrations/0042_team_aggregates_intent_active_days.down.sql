-- =============================================================================
-- 0042_team_aggregates_intent_active_days.down.sql
-- Reverses 0042_team_aggregates_intent_active_days.up.sql
-- =============================================================================

DELETE FROM prompt_templates
  WHERE key = 'today_pulse_narrative' AND version = 1;

ALTER TABLE team_aggregates
  DROP COLUMN IF EXISTS active_days_count;

ALTER TABLE team_aggregates
  DROP COLUMN IF EXISTS intent_distribution;
