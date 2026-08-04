-- =============================================================================
-- 0002_workspace_consent.up.sql
-- Phase 2 — Workspace & Consent Onboarding
--
-- Adds:
--   workspaces          — workspace entity
--   FK constraint       — memberships.workspace_id → workspaces.id
--   invitations         — invitation tokens for the consent onboarding flow
--
-- NOTE: Other Phase-2 tables (holiday_calendar, projects, project_members,
-- exclusion_rules, bot_accounts, leave_entries) are added in later migrations
-- when their sub-features (PRD §1.7–§1.9) are implemented.
--
-- Depends on: 0001_core_platform.up.sql
-- Down: 0002_workspace_consent.down.sql
-- =============================================================================

-- =============================================================================
-- WORKSPACES
-- One workspace per engineering team / organisation.
-- slug is server-generated (kebab-case + collision suffix); unique across the
-- platform and used in shareable URLs.
-- pseudonymise is the workspace-level flag from PRD §14.6 and Rules §4.10.3;
-- when TRUE every output surface (dashboard, report, export, snapshot) replaces
-- developer names with stable pseudonyms.
-- =============================================================================
CREATE TABLE workspaces (
  id               UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  slug             TEXT        NOT NULL,
  name             TEXT        NOT NULL,
  -- IANA timezone string, e.g. 'Asia/Calcutta', 'America/New_York'
  timezone         TEXT        NOT NULL,
  industry_tag     TEXT,
  logo_url         TEXT,
  -- Data retention (Rules §11.1): configurable 3–24 months
  retention_months SMALLINT    NOT NULL DEFAULT 12
                   CHECK (retention_months BETWEEN 3 AND 24),
  -- Pseudonymisation (PRD §14.6 + Rules §4.10.3)
  pseudonymise     BOOLEAN     NOT NULL DEFAULT FALSE,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX workspaces_slug_uidx ON workspaces (slug);

-- =============================================================================
-- MEMBERSHIPS — add FK constraint (expand step)
-- The column was created in 0001 without the constraint so that both tables
-- can be referenced in order without a chicken-and-egg problem.
-- This is the "contract" phase: we now add the FK.
-- =============================================================================
ALTER TABLE memberships
  ADD CONSTRAINT memberships_workspace_fk
  FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE;

-- =============================================================================
-- INVITATIONS
-- Tracks per-workspace email invitations.  The raw acceptance token is sent
-- in the invitation email ONLY; only its SHA-256 hash is stored here (same
-- pattern as sessions and magic_links).
--
-- Lifecycle:
--   created_at   — invitation created
--   expires_at   — token window (72 hours; a new token is issued on resend)
--   resent_at    — most recent resend; resent_count increments each time
--   accepted_at  — developer clicked Accept (consent level set simultaneously)
--   revoked_at   — admin revoked before acceptance
--
-- Uniqueness: one *active* (not revoked, not accepted) invitation per email
-- per workspace is enforced by the partial unique index below.  Once accepted
-- or revoked, a new invitation can be issued for the same email.
-- =============================================================================
CREATE TABLE invitations (
  id            UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id  UUID        NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  email         CITEXT      NOT NULL,
  role          TEXT        NOT NULL CHECK (role IN ('admin', 'manager', 'developer')),

  -- Hashed token stored; raw token travels only in the email link.
  token_hash    TEXT        NOT NULL,
  -- Token is valid for 72 hours. Resend generates a new token (and a new hash).
  expires_at    TIMESTAMPTZ NOT NULL,

  -- Lifecycle timestamps
  accepted_at   TIMESTAMPTZ,                    -- NULL until accepted
  revoked_at    TIMESTAMPTZ,                    -- NULL unless revoked

  -- Resend tracking (admin may resend; admin cannot pre-accept — Rules §4.4.2)
  resent_at     TIMESTAMPTZ,                    -- most recent resend time
  resent_count  SMALLINT    NOT NULL DEFAULT 0,

  -- Auditing: who created this invitation
  created_by    UUID        NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- One active invitation per email per workspace.
-- 'Active' = not accepted AND not revoked.
CREATE UNIQUE INDEX invitations_workspace_email_active_uidx
  ON invitations (workspace_id, email)
  WHERE accepted_at IS NULL AND revoked_at IS NULL;

-- Token lookup (acceptance flow)
CREATE UNIQUE INDEX invitations_token_hash_uidx
  ON invitations (token_hash);

-- Listing pending invitations for a workspace
CREATE INDEX invitations_workspace_pending_idx
  ON invitations (workspace_id, created_at DESC)
  WHERE accepted_at IS NULL AND revoked_at IS NULL;
