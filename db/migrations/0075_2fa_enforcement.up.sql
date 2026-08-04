-- =============================================================================
-- 0075_2fa_enforcement.up.sql
-- Module 14.3 — Two-Factor Authentication
--
-- Adds:
--   users.totp_pending_enc          — encrypted TOTP secret during enrollment
--                                     (expires after 10 min, checked in app)
--   users.totp_pending_expires_at   — expiry for the pending secret
--   users.totp_grace_ends_at        — deadline for workspace-enforced 2FA setup;
--                                     NULL when not currently under enforcement
--   workspace_flags.enforce_2fa_for_roles — roles for which the admin has
--                                     mandated 2FA. Closed to {admin, manager}
--                                     (developer is excluded per PRD §14.3).
--
-- Notes:
--   - users.totp_secret_enc (active secret) already exists from migration 0001.
--   - totp_recovery_codes already exists from migration 0072.
--   - Both columns on users use IF NOT EXISTS for safe re-runs.
--
-- Down: 0075_2fa_enforcement.down.sql
-- =============================================================================

-- Pending TOTP enrollment (temporary — cleared on verify or expiry)
ALTER TABLE users
  ADD COLUMN IF NOT EXISTS totp_pending_enc        TEXT,
  ADD COLUMN IF NOT EXISTS totp_pending_expires_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS totp_grace_ends_at      TIMESTAMPTZ;

-- Workspace-level 2FA role enforcement
ALTER TABLE workspace_flags
  ADD COLUMN IF NOT EXISTS enforce_2fa_for_roles TEXT[] NOT NULL DEFAULT '{}';

COMMENT ON COLUMN users.totp_pending_enc IS
  'AES-256-GCM encrypted TOTP secret during enrollment. Cleared after /me/2fa/verify or expiry.';
COMMENT ON COLUMN users.totp_pending_expires_at IS
  'Pending secret becomes invalid after this timestamp (10-minute enrollment window).';
COMMENT ON COLUMN users.totp_grace_ends_at IS
  'Set by workspace admin enforcement. User must enable 2FA before this deadline or be prompted at every login.';
COMMENT ON COLUMN workspace_flags.enforce_2fa_for_roles IS
  'Roles for which 2FA is mandated. Only admin and manager are valid values per PRD §14.3. Never includes developer.';

-- Index for the grace-period reminder BullMQ job
-- (finds users with active grace window who have not yet enabled 2FA)
CREATE INDEX IF NOT EXISTS users_totp_grace_idx
  ON users (totp_grace_ends_at)
  WHERE totp_grace_ends_at IS NOT NULL AND totp_secret_enc IS NULL;
