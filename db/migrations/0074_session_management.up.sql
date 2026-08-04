-- =============================================================================
-- 0074_session_management.up.sql
-- Module 14.4 — Session Management
--
-- Adds columns to the sessions table needed for the session list UI:
--   parsed_platform  — coarse device type derived from User-Agent at login time
--                      ('web', 'ios', 'android', 'api', 'unknown')
--   parsed_location  — best-effort approximate city from IP (nullable; left NULL
--                      when IP is private or geolocation is unavailable)
--   remember_me      — persists the "remember me" flag so idle-expiry windows
--                      (7 days default vs 30 days) can be checked per session
--
-- Also adds a composite index optimised for the list-active-sessions query.
--
-- Down: 0074_session_management.down.sql
-- =============================================================================

ALTER TABLE sessions
  ADD COLUMN IF NOT EXISTS parsed_platform TEXT    CHECK (parsed_platform IN ('web', 'ios', 'android', 'api', 'unknown')),
  ADD COLUMN IF NOT EXISTS parsed_location TEXT,
  ADD COLUMN IF NOT EXISTS remember_me     BOOLEAN NOT NULL DEFAULT false;

-- Partial index: covers list-active-sessions (WHERE user_id = $1 AND revoked_at IS NULL AND expires_at > now())
CREATE INDEX IF NOT EXISTS sessions_user_active_idx
  ON sessions (user_id, last_active DESC)
  WHERE revoked_at IS NULL;

-- Composite index for the cleanup worker (DELETE where expires_at old and revoked)
CREATE INDEX IF NOT EXISTS sessions_cleanup_idx
  ON sessions (expires_at, revoked_at)
  WHERE revoked_at IS NOT NULL;
