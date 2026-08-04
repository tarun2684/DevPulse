-- =============================================================================
-- 0075_2fa_enforcement.down.sql
-- Reverses 0075_2fa_enforcement.up.sql
-- =============================================================================

DROP INDEX IF EXISTS users_totp_grace_idx;

ALTER TABLE workspace_flags
  DROP COLUMN IF EXISTS enforce_2fa_for_roles;

ALTER TABLE users
  DROP COLUMN IF EXISTS totp_pending_enc,
  DROP COLUMN IF EXISTS totp_pending_expires_at,
  DROP COLUMN IF EXISTS totp_grace_ends_at;
