-- =============================================================================
-- 0073_auth_methods.up.sql
-- Module 14.1 — Authentication Methods (PRD §14.1)
--
-- Adds:
--   1. password_reset_tokens — single-use, 60-minute TTL tokens for password
--      reset flow.  Separate from magic_links (different purpose, different
--      expiry, different audit action family).
--   2. google_sso_states — ephemeral PKCE state rows for the Google SSO
--      authentication flow.  Separate from oauth_states (migration 0005)
--      which is used for Git platform integrations (GitHub / GitLab).
--      Sharing the same table would couple auth and integrations.
--   3. magic_links — type column added to distinguish 'login' vs future uses.
--      The table was created in 0001; this migration adds the column idempotently.
--
-- Rules §6.4 — expand/contract: all additions are new columns / new tables.
-- Down: 0073_auth_methods.down.sql
-- =============================================================================

-- =============================================================================
-- PASSWORD RESET TOKENS
--
-- Flow:
--   POST /auth/password-reset/request  → INSERT row, email token to user
--   POST /auth/password-reset/consume  → find by hash, verify expiry + used_at,
--                                        UPDATE users + password_history,
--                                        SET used_at, revoke all sessions
--
-- Token storage: raw token → email; SHA-256 hex stored here (never raw).
-- TTL: 60 minutes (PRD §14.2, Backend Rules §11.3.4).
-- Single-use: used_at SET on consumption; re-use returns PASSWORD_RESET_EXPIRED.
-- =============================================================================

CREATE TABLE password_reset_tokens (
  id         UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id    UUID        NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  -- SHA-256 hex digest of the raw token emailed to the user.
  -- Raw token is never persisted here.
  token_hash TEXT        NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  -- Set when token is consumed; subsequent attempts are rejected.
  used_at    TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX password_reset_tokens_hash_uidx
  ON password_reset_tokens (token_hash);

-- Support "invalidate all outstanding resets for a user" on new request
-- (security: issuing a new reset token implicitly invalidates the old one,
-- but we rely on used_at + expiry rather than a hard delete for auditability).
CREATE INDEX password_reset_tokens_user_created_idx
  ON password_reset_tokens (user_id, created_at DESC);

-- =============================================================================
-- GOOGLE SSO STATES
--
-- Used for the Google OAuth2 + PKCE flow (PRD §14.1 Google SSO).
-- One row per initiated OAuth flow, consumed on callback.
--
-- Columns:
--   state            — random opaque CSRF token sent as OAuth `state` parameter.
--   code_verifier    — PKCE code_verifier; code_challenge = BASE64URL(SHA256(code_verifier))
--                      sent to Google; verifier kept here, presented in token exchange.
--   redirect_uri     — the callback URI registered with Google (must match exactly).
--   user_id          — populated if this is a re-authentication for an existing user.
--                      NULL if this is a first-time SSO sign-up.
--   consumed_at      — set when the callback is processed (single-use).
--   expires_at       — 10 minutes; stale rows are cleaned up by a cron worker.
-- =============================================================================

CREATE TABLE google_sso_states (
  id             UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  state          TEXT        NOT NULL,
  code_verifier  TEXT        NOT NULL,
  redirect_uri   TEXT        NOT NULL,
  -- Populated when re-authenticating an existing SSO user; NULL for new sign-ups.
  user_id        UUID        REFERENCES users(id) ON DELETE CASCADE,
  consumed_at    TIMESTAMPTZ,
  expires_at     TIMESTAMPTZ NOT NULL,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX google_sso_states_state_active_uidx
  ON google_sso_states (state)
  WHERE consumed_at IS NULL;

CREATE INDEX google_sso_states_expires_at_idx
  ON google_sso_states (expires_at);

-- =============================================================================
-- magic_links — add `link_type` column (expand step)
--
-- The original magic_links table (migration 0001) has no type column — all
-- rows were assumed to be login links.  Adding the column prepares for future
-- uses (e.g. email verification, account linking) without schema lock.
-- Default 'login' ensures existing rows are classified correctly.
-- =============================================================================

ALTER TABLE magic_links
  ADD COLUMN IF NOT EXISTS link_type TEXT NOT NULL DEFAULT 'login'
  CHECK (link_type IN ('login'));
-- Note: CHECK constraint will expand as new types are added in later migrations.

-- Partial index: fast lookup of unexpired, unused login links (hot path)
CREATE INDEX IF NOT EXISTS magic_links_active_login_idx
  ON magic_links (token_hash)
  WHERE used_at IS NULL AND link_type = 'login';
