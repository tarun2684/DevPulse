-- =============================================================================
-- 0001_core_platform.up.sql
-- Phase 1 — Core Platform: users, auth, memberships, consent_states, audit_log
--
-- Run order: this migration is the root; nothing depends on it yet.
-- Down: 0001_core_platform.down.sql
-- =============================================================================

-- Required for case-insensitive email storage and lookup.
CREATE EXTENSION IF NOT EXISTS citext;

-- =============================================================================
-- USERS
-- Stores identity for all workspace members. password_hash is NULL for
-- SSO-only accounts; sso_provider tracks which provider authenticated them.
-- =============================================================================
CREATE TABLE users (
  id              UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  email           CITEXT      NOT NULL,
  full_name       TEXT        NOT NULL,
  password_hash   TEXT,                         -- NULL for SSO-only
  sso_provider    TEXT        CHECK (sso_provider IN ('google')),
  totp_secret_enc TEXT,                         -- AES-256 / KMS-derived key; NULL until 2FA enabled
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX users_email_uidx      ON users (email);
CREATE INDEX        users_created_at_idx  ON users (created_at DESC);

-- =============================================================================
-- PASSWORD HISTORY
-- Last N hashes kept so we can reject reuse (PRD §14.2, Rules §11.3.2).
-- Application enforces "last 5" by querying ORDER BY created_at DESC LIMIT 5.
-- =============================================================================
CREATE TABLE password_history (
  id         UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id    UUID        NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  hash       TEXT        NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX password_history_user_created_idx
  ON password_history (user_id, created_at DESC);

-- =============================================================================
-- SESSIONS
-- Raw token is NEVER stored — only the SHA-256 hash (Rules §11.3.4).
-- revoked_at is set by explicit revoke or "revoke all other".
-- =============================================================================
CREATE TABLE sessions (
  id           UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id      UUID        NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash   TEXT        NOT NULL,
  device_label TEXT,
  ip           INET,
  user_agent   TEXT,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_active  TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at   TIMESTAMPTZ NOT NULL,
  revoked_at   TIMESTAMPTZ
);

CREATE UNIQUE INDEX sessions_token_hash_uidx ON sessions (token_hash);
CREATE INDEX        sessions_user_id_idx     ON sessions (user_id);
CREATE INDEX        sessions_expires_at_idx  ON sessions (expires_at);  -- for cleanup jobs

-- =============================================================================
-- MAGIC LINKS
-- One-time passwordless login links; 15-minute TTL (PRD §14.1, Rules §11.3.4).
-- used_at prevents replay; application rejects if used_at IS NOT NULL.
-- =============================================================================
CREATE TABLE magic_links (
  id         UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id    UUID        NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT        NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  used_at    TIMESTAMPTZ
);

CREATE UNIQUE INDEX magic_links_token_hash_uidx ON magic_links (token_hash);
CREATE INDEX        magic_links_user_id_idx     ON magic_links (user_id);

-- =============================================================================
-- MEMBERSHIPS
-- Represents one user's membership in one workspace.
-- workspace_id FK is added in migration 0002 once the workspaces table exists
-- (expand/contract pattern per Rules §6.4 — never combine schema change with
-- code that requires it in the same release).
-- =============================================================================
CREATE TABLE memberships (
  id            UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id  UUID        NOT NULL,           -- FK constraint added in 0002
  user_id       UUID        NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  role          TEXT        NOT NULL CHECK (role IN ('admin', 'manager', 'developer')),
  -- 'invited'  = invitation sent, not yet accepted
  -- 'active'   = accepted and participating
  -- 'removed'  = removed by admin; data retained per PRD §11.2
  status        TEXT        NOT NULL DEFAULT 'invited'
                CHECK (status IN ('invited', 'active', 'removed')),
  invited_by    UUID        REFERENCES users(id) ON DELETE SET NULL,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX memberships_workspace_user_uidx ON memberships (workspace_id, user_id);
CREATE INDEX        memberships_workspace_id_idx    ON memberships (workspace_id);
CREATE INDEX        memberships_user_id_idx         ON memberships (user_id);

-- =============================================================================
-- CONSENT STATES
-- One row per membership. This is the live, authoritative consent state.
-- History of changes lives in audit_log (same-transaction writes per Rules §4.7).
--
-- State machine (Rules §4.1):
--   not_invited → pending → accepted_no_consent ↔ individual_consent
--                any active state ↔ paused (snapshot in pre_pause_state)
--
-- Scoped consent flags (PRD §1.3, Rules §4.1):
--   metrics_consent and ai_narrative_consent are independent booleans.
--   Both are FALSE on row creation; developer sets them on acceptance or later.
-- =============================================================================
CREATE TABLE consent_states (
  membership_id        UUID        PRIMARY KEY
                       REFERENCES memberships(id) ON DELETE CASCADE,

  -- Closed set enforced by CHECK (Rules §3.4 — closed sets as literal unions).
  state                TEXT        NOT NULL DEFAULT 'not_invited'
                       CHECK (state IN (
                         'not_invited',
                         'pending',
                         'accepted_no_consent',
                         'individual_consent',
                         'paused'
                       )),

  -- Scoped consent flags. Both default FALSE.
  -- When state = 'individual_consent', at least one of these SHOULD be TRUE.
  -- Application enforces that if both are set to FALSE, state drops to accepted_no_consent.
  metrics_consent      BOOLEAN     NOT NULL DEFAULT FALSE,
  ai_narrative_consent BOOLEAN     NOT NULL DEFAULT FALSE,

  -- State transition timestamps — each nullable until that state is reached.
  -- Populated once and never cleared; provide a lightweight paper trail without
  -- querying audit_log for common "when was X invited?" lookups.
  invited_at           TIMESTAMPTZ,             -- when invitation email was sent
  accepted_at          TIMESTAMPTZ,             -- when developer clicked Accept
  consent_granted_at   TIMESTAMPTZ,             -- when individual_consent was first granted
  paused_at            TIMESTAMPTZ,             -- most recent pause timestamp

  -- Snapshot of state immediately before a pause so resume can restore it correctly.
  -- Only 'accepted_no_consent' | 'individual_consent' are valid pre-pause states.
  pre_pause_state      TEXT        CHECK (pre_pause_state IN (
                         'accepted_no_consent',
                         'individual_consent'
                       )),

  updated_at           TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Query patterns: find non-consented members, find paused members, consent fingerprint
CREATE INDEX consent_states_state_idx       ON consent_states (state);
CREATE INDEX consent_states_metrics_idx     ON consent_states (metrics_consent) WHERE metrics_consent = TRUE;
CREATE INDEX consent_states_ai_narrative_idx ON consent_states (ai_narrative_consent) WHERE ai_narrative_consent = TRUE;

-- =============================================================================
-- AUDIT LOG
-- Immutable append-only record (Rules §13.8).
-- Written in the SAME TRANSACTION as the action it records (Rules §4.7.1).
-- Retention: 12 months minimum (Rules §4.7.2); enforced by maintenance job.
-- Uses BIGSERIAL per Rules §5.6.1 (high-volume append-only).
--
-- prior_state / new_state: JSONB snapshots of the relevant entity before/after.
-- metadata: any extra context not captured by prior/new (e.g. IP, user-agent).
-- =============================================================================
CREATE TABLE audit_log (
  id            BIGSERIAL   PRIMARY KEY,
  workspace_id  UUID,                           -- NULL only for pre-workspace events
  actor_user_id UUID        REFERENCES users(id) ON DELETE SET NULL,
  action_type   TEXT        NOT NULL,           -- e.g. 'consent.updated', 'invitation.created'
  target_type   TEXT,                           -- 'membership' | 'invitation' | 'workspace' | ...
  target_id     TEXT,                           -- UUID cast to text; avoids cross-type FK
  prior_state   JSONB,                          -- entity snapshot before action
  new_state     JSONB,                          -- entity snapshot after action
  metadata      JSONB       NOT NULL DEFAULT '{}',
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Primary access patterns: admin audit list (workspace + time), history per resource
CREATE INDEX audit_log_workspace_created_idx ON audit_log (workspace_id, created_at DESC);
CREATE INDEX audit_log_target_idx            ON audit_log (target_type, target_id);
CREATE INDEX audit_log_actor_idx             ON audit_log (actor_user_id, created_at DESC);
