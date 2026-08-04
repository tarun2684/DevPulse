DELETE FROM prompt_templates WHERE key IN ('pace_forecast', 'inactivity_forecast', 'pr_backlog_forecast') AND version = 1;

DROP TABLE IF EXISTS forecast_generation_runs;

DROP INDEX IF EXISTS forecasts_workspace_subject_idx;
DROP INDEX IF EXISTS forecasts_workspace_kind_idx;
DROP TABLE IF EXISTS forecasts;
