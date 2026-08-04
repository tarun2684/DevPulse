-- Revert developer_insight prompt to v1.

DELETE FROM prompt_templates
WHERE key = 'developer_insight' AND version = 2;

UPDATE prompt_templates
SET active = TRUE
WHERE key = 'developer_insight' AND version = 1;
