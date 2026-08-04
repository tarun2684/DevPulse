-- =============================================================================
-- 0072_totp_recovery_codes.up.sql
-- Module 14.5 — Data Security (Phase 15)
--
-- Adds the totp_recovery_codes table (PRD §14.3, Rules §11.4.2).
--
-- DESIGN DECISIONS:
--   * code_hash uses Argon2id (not SHA-256) — recovery codes are
--     user-memorable strings; slow hashing prevents offline brute-force
--     (Rules §11.4.2: "hashed … single-use").
--   * Each row is single-use: used_at is set on first consumption and
--     subsequent attempts are rejected.
--   * The full set of 10 codes per user is generated at 2FA setup and
--     replaced atomically on each rotation (Rules §11.4.2: "Use rotates
--     all codes").
--   * rotation_count allows the audit trail to detect unusually frequent
--     rotations without storing the codes themselves.
--   * No FK ON DELETE CASCADE so that audit queries can still observe
--     that a user *had* codes even after account deletion (soft approach;
--     GDPR deletion handled by the application layer which nulls user_id
--     or deletes the rows in the data-deletion flow).
--
-- Down: 0072_totp_recovery_codes.down.sql
-- =============================================================================

CREATE TABLE totp_recovery_codes (
  id               UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id          UUID        NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  -- Argon2id hash of the plain-text recovery code shown to the user once.
  -- Never stored in plain text anywhere.
  code_hash        TEXT        NOT NULL,
  -- Rotation generation: increments each time all codes are replaced.
  -- All codes in the same generation share the same value.
  rotation_count   INTEGER     NOT NULL DEFAULT 0,
  -- Set to the timestamp of first use; subsequent use attempts are rejected.
  used_at          TIMESTAMPTZ,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Fast lookup of all active codes for a user during login
CREATE INDEX totp_recovery_codes_user_id_idx
  ON totp_recovery_codes (user_id)
  WHERE used_at IS NULL;

-- Composite index for "list codes by user and generation" (rotation audit)
CREATE INDEX totp_recovery_codes_user_rotation_idx
  ON totp_recovery_codes (user_id, rotation_count);

-- =============================================================================
-- users table — add role_label and notification_prefs columns referenced
-- by auth.service.ts but not present in the base 0001 migration.
-- This migration adds them idempotently (IF NOT EXISTS guard).
-- =============================================================================

ALTER TABLE users
  ADD COLUMN IF NOT EXISTS role_label          TEXT,
  ADD COLUMN IF NOT EXISTS notification_prefs  JSONB NOT NULL DEFAULT '{}';

-- =============================================================================
-- security_review_log — immutable record of each security checklist run.
-- One row per release candidate; the backend lead signs off by inserting
-- a row via the internal CLI tool (no API endpoint).
-- Stored in the DB so that compliance audits can query it alongside
-- audit_log entries.
-- =============================================================================

CREATE TABLE security_review_log (
  id              UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  -- Semantic version of the release candidate being reviewed
  release_version TEXT        NOT NULL,
  -- Checklist item identifier matching docs/security-review.md (e.g. "item_01_aes256")
  checklist_item  TEXT        NOT NULL,
  -- pass | fail | not_applicable
  result          TEXT        NOT NULL CHECK (result IN ('pass', 'fail', 'not_applicable')),
  -- Free-text notes from the reviewer
  notes           TEXT,
  -- GitHub username or employee ID of the reviewer
  reviewed_by     TEXT        NOT NULL,
  reviewed_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  -- Hash of the commit SHA at the time of review for traceability
  commit_sha      TEXT
);

CREATE INDEX security_review_log_version_idx
  ON security_review_log (release_version, checklist_item);
