-- =============================================================================
-- 0004_admin_profile.down.sql
-- Reverses 0004_admin_profile.up.sql.
-- =============================================================================

ALTER TABLE users
  DROP COLUMN IF EXISTS notification_prefs,
  DROP COLUMN IF EXISTS role_label;
