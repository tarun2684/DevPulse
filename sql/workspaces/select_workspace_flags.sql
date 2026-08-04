-- select_workspace_flags.sql
-- Returns workspace_flags row for a workspace (admin-only reads).
--
-- Parameters:
--   $1  workspace_id  UUID
--
-- Returns NULL if no flags row exists — caller treats as all-defaults.

SELECT
  workspace_id,
  leaderboard_enabled,
  developer_card_enabled,
  pseudonymise_names,
  updated_at
FROM workspace_flags
WHERE workspace_id = $1::uuid;
