-- =============================================================================
-- 0074_session_management.down.sql
-- Reverses 0074_session_management.up.sql
-- =============================================================================

DROP INDEX IF EXISTS sessions_user_active_idx;
DROP INDEX IF EXISTS sessions_cleanup_idx;

ALTER TABLE sessions
  DROP COLUMN IF EXISTS parsed_platform,
  DROP COLUMN IF EXISTS parsed_location,
  DROP COLUMN IF EXISTS remember_me;
