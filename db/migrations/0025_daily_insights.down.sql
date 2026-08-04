DELETE FROM prompt_templates WHERE key IN ('developer_insight', 'project_insight', 'team_insight') AND version = 1;

DROP TABLE IF EXISTS insight_generation_runs;

DROP INDEX IF EXISTS insights_workspace_period_type_severity_idx;
DROP INDEX IF EXISTS insights_workspace_subject_idx;
DROP TABLE IF EXISTS insights;
