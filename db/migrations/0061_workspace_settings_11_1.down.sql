-- =============================================================================
-- 0061_workspace_settings_11_1.down.sql
-- Reverses 0061_workspace_settings_11_1.up.sql (contract phase).
-- =============================================================================

DROP TABLE IF EXISTS workspace_billing;

DROP INDEX IF EXISTS workspaces_delete_at_idx;
ALTER TABLE workspaces DROP COLUMN IF EXISTS delete_at;

DROP INDEX IF EXISTS workspaces_status_idx;
ALTER TABLE workspaces DROP COLUMN IF EXISTS status;

ALTER TABLE workspace_flags DROP COLUMN IF EXISTS pseudonymise_names;
