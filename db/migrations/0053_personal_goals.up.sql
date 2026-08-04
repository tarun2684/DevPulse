-- =============================================================================
-- 0053_personal_goals.up.sql
-- Module 9.4 — Personal Goal Setting (PRD §9.4)
--
-- Personal goals are STRICTLY PRIVATE to the developer.  No manager or admin
-- visibility.  No aggregation into team-level views.  No leakage into insights.
-- Plan gate: Growth plan only (PRD §12.1).
--
-- New table
-- ---------
--   personal_goals
--     One row per goal.  Kind is immutable after creation.  Status transitions:
--       active → completed  (worker sets when percent_complete >= 100)
--       active → abandoned  (developer soft-deletes via DELETE endpoint)
--
--   Uniqueness: (membership_id, period_start, kind) — a developer can only have
--   one active goal of each kind in any given period start.  ON CONFLICT enforces
--   this at DB level.
--
-- New column on memberships
-- -------------------------
--   memberships.ai_encouragement_opt_in  BOOLEAN DEFAULT FALSE
--     Developer opts in to mid-week AI encouragement notes (PRD §9.4).
--     Expand phase only (Rules §6.4) — additive nullable-then-default column.
--
-- Progress JSONB shape (written only by the goal_progress worker):
--   {
--     "current_value":    number,  -- unit depends on kind
--     "percent_complete": number,  -- 0–100, may exceed 100
--     "on_track":         boolean
--   }
--
-- Target JSONB shape (written at creation, validated by Zod):
--   commit_frequency:      { "per_week": number }
--   pr_review_count:       { "count": number }            -- total for period
--   active_days:           { "per_week": number }         -- or per_month
--   commit_context_score:  { "minimum": number }          -- 0-100
--   custom:                { "label": string, "value": number }
--
-- Rules §5.6.1  — UUID PK via gen_random_uuid()
-- Rules §5.6.2  — created_at + updated_at on mutable table
-- Rules §5.6.3  — TIMESTAMPTZ everywhere
-- Rules §5.6.5  — enumerated values as TEXT NOT NULL with CHECK
-- Rules §5.6.6  — FK ON DELETE explicit
-- Down: 0053_personal_goals.down.sql
-- =============================================================================

-- ---------------------------------------------------------------------------
-- 1.  memberships — add ai_encouragement_opt_in (expand phase)
-- ---------------------------------------------------------------------------

ALTER TABLE memberships
  ADD COLUMN IF NOT EXISTS ai_encouragement_opt_in BOOLEAN NOT NULL DEFAULT FALSE;

COMMENT ON COLUMN memberships.ai_encouragement_opt_in IS
  'Developer opt-in for mid-week AI encouragement notes on active goals (PRD §9.4). '
  'Default FALSE — opt-in is explicit and developer-controlled. '
  'Growth plan only; toggled via PATCH /api/v1/workspaces/:workspaceId/me/preferences.';

-- ---------------------------------------------------------------------------
-- 2.  personal_goals — core fact table
-- ---------------------------------------------------------------------------

CREATE TABLE personal_goals (
  id              UUID          PRIMARY KEY DEFAULT gen_random_uuid(),

  -- The developer who owns this goal.  Cascade on membership removal:
  -- their data is gone anyway and goals are strictly personal (not historical
  -- workspace records like kudos).
  membership_id   UUID          NOT NULL
                  REFERENCES memberships(id) ON DELETE CASCADE,

  -- What metric the goal tracks.  Immutable after creation (enforced at
  -- service layer; kind drives progress-computation logic).
  kind            TEXT          NOT NULL
                  CHECK (kind IN (
                    'commit_frequency',
                    'pr_review_count',
                    'active_days',
                    'commit_context_score',
                    'custom'
                  )),

  -- Type-specific target.  Validated by Zod schemas at the API boundary.
  target          JSONB         NOT NULL,

  -- Period granularity.
  period_type     TEXT          NOT NULL
                  CHECK (period_type IN ('weekly', 'monthly')),

  -- Inclusive date range.  Application layer sets period_end from period_start.
  --   weekly:  period_end = period_start + 6 days
  --   monthly: period_end = last day of period_start's month
  period_start    DATE          NOT NULL,
  period_end      DATE          NOT NULL,

  -- Progress snapshot — computed and overwritten daily by the goal_progress worker.
  -- NULL until the first worker run after creation.
  progress        JSONB,

  -- Lifecycle state.
  status          TEXT          NOT NULL DEFAULT 'active'
                  CHECK (status IN ('active', 'completed', 'abandoned')),

  -- Set by the worker when percent_complete >= 100.
  completed_at    TIMESTAMPTZ,

  -- Rate-limit guard: one AI encouragement per goal per period.
  -- Set by the worker after sending encouragement.
  encouragement_sent_at  TIMESTAMPTZ,

  created_at      TIMESTAMPTZ   NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ   NOT NULL DEFAULT now()
);

COMMENT ON TABLE personal_goals IS
  'Developer personal goals (PRD §9.4).  Strictly private — no manager or admin '
  'visibility.  Growth plan only.  Status: active → completed (worker) or abandoned '
  '(soft-delete via PATCH endpoint).';

COMMENT ON COLUMN personal_goals.kind IS
  'Goal type — immutable after creation.  Drives which aggregate column the '
  'goal_progress worker reads.';

COMMENT ON COLUMN personal_goals.target IS
  'Type-specific target shape validated by Zod.  E.g. commit_frequency: {per_week:10}.';

COMMENT ON COLUMN personal_goals.progress IS
  'Current progress snapshot written by the goal_progress worker.  '
  'Shape: {current_value, percent_complete, on_track}.  NULL until first worker run.';

COMMENT ON COLUMN personal_goals.encouragement_sent_at IS
  'Rate-limit guard.  One AI encouragement per goal per period.  Set by worker '
  'after generating encouragement when developer opted in and AI is enabled.';

-- ── Indexes ──────────────────────────────────────────────────────────────────

-- Uniqueness: one active/completed goal of each kind per period_start.
-- ON CONFLICT on this index makes POST /me/goals idempotent on duplicate kind+period.
-- 'abandoned' goals are excluded — developer may re-create after abandoning.
CREATE UNIQUE INDEX personal_goals_dedup_uidx
  ON personal_goals (membership_id, period_start, kind)
  WHERE status IN ('active', 'completed');

-- Supports: GET /me/goals list and worker batch query.
CREATE INDEX personal_goals_membership_status_idx
  ON personal_goals (membership_id, status, period_start DESC);

-- Supports: worker selecting active goals within their period window.
CREATE INDEX personal_goals_active_period_idx
  ON personal_goals (status, period_end)
  WHERE status = 'active';

-- Constraint: period_end must be >= period_start.
ALTER TABLE personal_goals
  ADD CONSTRAINT personal_goals_period_check
  CHECK (period_end >= period_start);
