-- =============================================================================
-- 0008_project_setup.up.sql
-- PRD Module 1.7 — Project Setup
--
-- Adds three tables:
--
--   projects         — named workspace projects; one project can span many
--                      repos and members.
--
--   project_members  — many-to-many: projects ↔ workspace memberships.
--                      A member can be assigned to multiple projects; a project
--                      can have multiple members.
--
--   project_repos    — many-to-many: projects ↔ repositories.
--                      A repository can belong to multiple projects; a project
--                      can reference multiple repos.  This junction was
--                      deferred from Module 1.5 because the projects table
--                      did not exist at that point.
--
-- Lifecycle:
--   active          — normal operation; data collection running.
--   archived        — data collection paused; history retained; no new events.
--   pending_delete  — 30-day grace period before hard deletion by the worker
--                     job.  The project is visible in the UI with a countdown.
--                     Calling restore() clears this state.
--
-- Hard delete:
--   After delete_at has passed, the daily projects.hard_delete worker deletes
--   the projects row.  ON DELETE CASCADE removes project_members and
--   project_repos entries.  The underlying repositories, memberships, and any
--   already-ingested metrics are NOT deleted — they are retained for audit and
--   historical analysis.  When future metric-aggregate tables reference
--   project_id they MUST use ON DELETE SET NULL (not CASCADE) so historical
--   data survives the project deletion.
--
-- Depends on: 0002_workspace_consent.up.sql (workspaces, users, memberships)
--             0006_repository_selection.up.sql (repositories)
-- Down: 0008_project_setup.down.sql
-- =============================================================================

-- =============================================================================
-- PROJECTS
-- =============================================================================
CREATE TABLE projects (
  id            UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id  UUID        NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,

  -- Human-readable project name.  Unique within the workspace (case-insensitive)
  -- when not in pending_delete state.  Partial index allows recycling a name
  -- once the old project has been scheduled for deletion.
  name          TEXT        NOT NULL,

  description   TEXT,

  -- Closed set (TEXT + CHECK per Rules §5.6.5 — avoid Postgres ENUM types).
  status        TEXT        NOT NULL DEFAULT 'active'
                CHECK (status IN ('active', 'archived', 'pending_delete')),

  -- Populated when status moves to pending_delete.
  -- NULL for active and archived projects.
  delete_at     TIMESTAMPTZ,

  -- Populated when status moves to archived.
  archived_at   TIMESTAMPTZ,

  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Unique project name within a workspace, excluding pending-delete projects.
-- A workspace may create "Frontend" while the old "Frontend" is pending deletion.
CREATE UNIQUE INDEX projects_workspace_name_uidx
  ON projects (workspace_id, LOWER(name))
  WHERE status != 'pending_delete';

-- Fast status filtering (most queries include a status filter).
CREATE INDEX projects_workspace_status_idx
  ON projects (workspace_id, status);

-- Daily hard-delete worker lookup: all projects past their delete_at.
CREATE INDEX projects_delete_at_idx
  ON projects (delete_at)
  WHERE delete_at IS NOT NULL;

-- =============================================================================
-- PROJECT MEMBERS
-- Many-to-many between projects and workspace memberships.
-- added_by / added_at provide an audit trail at the row level; full history
-- is also in audit_log.
-- ON DELETE CASCADE: removing a project cascades to remove all its member
-- assignments (NOT the memberships themselves — those are retained).
-- =============================================================================
CREATE TABLE project_members (
  project_id    UUID        NOT NULL REFERENCES projects(id)    ON DELETE CASCADE,
  membership_id UUID        NOT NULL REFERENCES memberships(id) ON DELETE CASCADE,
  added_by      UUID        NOT NULL REFERENCES users(id)       ON DELETE RESTRICT,
  added_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (project_id, membership_id)
);

-- Fast reverse lookup: "which projects is membership X in?"
CREATE INDEX project_members_membership_idx
  ON project_members (membership_id);

-- =============================================================================
-- PROJECT REPOS
-- Many-to-many between projects and repositories.
-- Deferred from Module 1.5 because the projects table did not exist at that
-- point.  Now created here alongside the projects table.
-- A repository can be assigned to multiple projects; a project can have
-- multiple repositories.
-- =============================================================================
CREATE TABLE project_repos (
  project_id    UUID        NOT NULL REFERENCES projects(id)     ON DELETE CASCADE,
  repository_id UUID        NOT NULL REFERENCES repositories(id) ON DELETE CASCADE,
  added_by      UUID        NOT NULL REFERENCES users(id)        ON DELETE RESTRICT,
  added_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (project_id, repository_id)
);

-- Fast reverse lookup: "which projects contain repository X?"
CREATE INDEX project_repos_repository_idx
  ON project_repos (repository_id);
