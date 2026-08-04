-- 0056_skill_profiles.up.sql
-- Module 9.6: Skill and Focus Profile (PRD §9.6).
--
-- One row per developer.  The dimensions JSONB maps each of the 5 fixed
-- dimension names to a score in [0, 100]:
--
--   { "Frontend": 72, "Backend": 55, "Testing": 40,
--     "Refactoring": 88, "Documentation": 30 }
--
-- Dimension list resolved from PRD Appendix A open item:
--   Frontend, Backend, Testing, Refactoring, Documentation
-- (source: Backend Plan §16.7 suggested defaults; confirmed by product)
--
-- history is an append-only JSONB array of snapshots:
--   [ { "computed_at": "2026-07-04T06:00:00Z",
--       "dimensions": { "Frontend": 68, ... } }, ... ]
-- Capped at 26 entries (≈ 6 months of weekly snapshots).  Worker trims
-- oldest entry when inserting if cap is exceeded.
--
-- shared_with_manager is the developer's explicit sharing gate.
-- It is completely independent of metrics_consent.  A manager can view this
-- developer's skill profile ONLY when shared_with_manager = true.
--
-- Expand phase (Rules §6.4): additive only.

CREATE TABLE skill_profiles (
  -- One profile per developer (workspace_id stored for manager lookup join)
  membership_id   UUID        PRIMARY KEY REFERENCES memberships(id) ON DELETE CASCADE,
  workspace_id    UUID        NOT NULL    REFERENCES workspaces(id)  ON DELETE CASCADE,

  -- Current radar data.  Keys are the 5 fixed dimension names; values are 0-100.
  -- The worker validates that all 5 keys are present before writing.
  dimensions      JSONB       NOT NULL,

  -- Append-only history of prior snapshots, capped at 26 entries.
  -- Each entry: { computed_at: ISO-8601 string, dimensions: { dim: score } }
  history         JSONB       NOT NULL    DEFAULT '[]',

  -- Developer's explicit opt-in to share this view with their manager.
  -- Default false — private until the developer explicitly enables sharing.
  shared_with_manager BOOLEAN NOT NULL    DEFAULT FALSE,

  -- When the current dimensions were last computed by the worker.
  computed_at     TIMESTAMPTZ NOT NULL,

  created_at      TIMESTAMPTZ NOT NULL    DEFAULT now(),
  updated_at      TIMESTAMPTZ NOT NULL    DEFAULT now()
);

-- Manager lookup: given a membershipId, check shared_with_manager quickly.
CREATE INDEX skill_profiles_workspace_shared_idx
  ON skill_profiles (workspace_id, membership_id)
  WHERE shared_with_manager = TRUE;
