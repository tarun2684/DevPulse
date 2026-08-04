DELETE FROM prompt_templates WHERE key = 'nl_query_answer' AND version = 1;

DROP INDEX IF EXISTS nl_query_history_workspace_manager_idx;
DROP TABLE IF EXISTS nl_query_history;
