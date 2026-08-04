-- =============================================================================
-- 0016_sync_status.down.sql
-- Reverses 0016_sync_status.up.sql.
-- WARNING: destroys all sync error history and polling configuration.
-- =============================================================================

DROP TABLE IF EXISTS workspace_polling_config CASCADE;
DROP TABLE IF EXISTS sync_errors CASCADE;
