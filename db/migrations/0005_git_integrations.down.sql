-- =============================================================================
-- 0005_git_integrations.down.sql
-- Reverses 0005_git_integrations.up.sql.
-- WARNING: drops all integration and OAuth-state data.
-- =============================================================================

DROP TABLE IF EXISTS oauth_states   CASCADE;
DROP TABLE IF EXISTS integrations   CASCADE;
