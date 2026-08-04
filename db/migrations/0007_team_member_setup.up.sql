-- =============================================================================
-- 0007_team_member_setup.up.sql
-- PRD Module 1.6 — Team Member Setup
--
-- Adds:
--   git_identities — maps workspace members to their git handles on each
--                    platform so the ingestion layer can attribute commits
--                    to the correct DevPulse developer.
--
-- Design decisions:
--
--   workspace_id is denormalized here (it is already reachable via
--   membership_id → memberships.workspace_id) to allow a workspace-scoped
--   unique constraint on (workspace_id, platform, handle) without a
--   subquery in the UNIQUE index.
--
--   Why workspace-scoped and not global?
--   The same GitHub handle 'alice' can legitimately belong to an engineer at
--   Company A (workspace A) AND at Company B (workspace B) — same person,
--   two separate DevPulse workspaces.  A global UNIQUE (platform, handle)
--   would prevent this and is the backend plan's known limitation addressed
--   here.
--
--   Multiple identities per member:
--   The spec allows one member to have multiple git handles per platform,
--   e.g. personal GitHub account + work GitHub account.  The unique index
--   prevents the SAME handle from being claimed by TWO different members
--   within the same workspace, but allows one member to have multiple rows.
--
-- Depends on: 0001_core_platform.up.sql (memberships), 0002_workspace_consent.up.sql
-- Down: 0007_team_member_setup.down.sql
-- =============================================================================

CREATE TABLE git_identities (
  id               UUID        PRIMARY KEY DEFAULT gen_random_uuid(),

  -- Workspace scope (denormalized for efficient unique constraint)
  workspace_id     UUID        NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,

  -- The workspace member whose commits should be attributed to this handle
  membership_id    UUID        NOT NULL REFERENCES memberships(id) ON DELETE CASCADE,

  -- Platform this handle belongs to
  platform         TEXT        NOT NULL CHECK (platform IN ('github', 'gitlab')),

  -- The git username as it appears in commits / platform profiles.
  -- Stored as-is; uniqueness enforced case-insensitively via LOWER(handle).
  handle           TEXT        NOT NULL,

  -- Platform's numeric user ID — stable across handle renames.
  -- NULL is acceptable when added manually (admin doesn't know the numeric ID).
  -- Populated automatically when the handle is resolved via the platform API.
  external_user_id TEXT,

  created_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Primary uniqueness: one handle per platform per workspace.
-- Prevents two different members in the same workspace from claiming the same
-- git identity (which would cause commits to be double-attributed).
-- Case-insensitive: 'Alice' and 'alice' on GitHub are the same account.
CREATE UNIQUE INDEX git_identities_workspace_platform_handle_uidx
  ON git_identities (workspace_id, platform, LOWER(handle));

-- Fast per-member lookup (list all handles for a member)
CREATE INDEX git_identities_membership_idx
  ON git_identities (membership_id);

-- Fast reverse lookup: "which member owns this git handle in workspace X?"
-- Used by the ingestion pipeline to attribute commits to members.
CREATE INDEX git_identities_workspace_platform_idx
  ON git_identities (workspace_id, platform);
