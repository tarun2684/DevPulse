-- 0040_developer_narrative_prompt_v2.down.sql
-- Reverses 0040_developer_narrative_prompt_v2.up.sql

-- Remove v2 (which was inserted by up).
DELETE FROM prompt_templates
 WHERE key = 'weekly_narrative_developer'
   AND version = 2;

-- Restore v1 as active.
UPDATE prompt_templates
   SET active = true
 WHERE key = 'weekly_narrative_developer'
   AND version = 1;
