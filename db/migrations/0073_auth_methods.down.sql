-- =============================================================================
-- 0073_auth_methods.down.sql
-- Reverses 0073_auth_methods.up.sql
-- =============================================================================

-- Remove the magic_links partial index added in this migration
DROP INDEX IF EXISTS magic_links_active_login_idx;

-- Remove the link_type column added to magic_links (contract step)
ALTER TABLE magic_links
  DROP COLUMN IF EXISTS link_type;

-- Drop google_sso_states
DROP TABLE IF EXISTS google_sso_states;

-- Drop password_reset_tokens
DROP TABLE IF EXISTS password_reset_tokens;
