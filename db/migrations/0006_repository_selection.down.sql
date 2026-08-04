-- =============================================================================
-- 0006_repository_selection.down.sql
-- Reverses 0006_repository_selection.up.sql.
-- WARNING: drops all repository and bot-account data.
-- =============================================================================

DROP TABLE IF EXISTS bot_accounts   CASCADE;
DROP TABLE IF EXISTS repositories   CASCADE;
