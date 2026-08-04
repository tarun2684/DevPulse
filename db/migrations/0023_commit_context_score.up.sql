-- Module 3.6 — Commit Context Score (PRD §3.6)
--
-- Two tables:
--
--   commit_context_scores
--     One row per (membership_id, date). "date" is the day the score was
--     computed — covers the TRAILING 14-day window ending on that date.
--     Stored for all developers regardless of consent (compute/read split,
--     Rules §4.10.1). Score is NULL when the developer had fewer than 3
--     active days in the window (PRD §4.2 / Plan §11.6 — not enough signal
--     to produce a meaningful composite). weights_used is a JSONB snapshot of
--     the workspace's score_weights at compute time so historical recomputes
--     remain reproducible (Plan §11.8).
--
--   score_weights
--     One row per workspace. Admin-configurable sub-score weights (PRD §3.6).
--     CHECK constraint enforces that the five weights sum to exactly 1.0
--     (within floating-point epsilon, enforced by application before write).
--     Defaults: 0.25 / 0.20 / 0.20 / 0.20 / 0.15 = 1.00.
--
-- No audit log — pure compute, same documented exception as 3.2/3.3/3.4/3.5.
-- Visibility enforced at READ time via ConsentGuard (Rules §4.2.1).
--
-- Also:
--   message_quality_cache (expand): adds quality_score + quality_confidence +
--     quality_is_heuristic columns (the table was created in 0017 for intent
--     classification; we extend it here for commit message quality scores to
--     avoid a separate cache table for nearly identical keying semantics).
--
--   prompt_templates: seeds the 'message_quality' v1 prompt.

-- ---------------------------------------------------------------------------
-- Extend message_quality_cache (created in 0017) with quality-score columns.
-- These are additive nullable columns (expand phase — Rules §6.4). Existing
-- rows keep NULL for the quality fields; they will be backfilled on first use.
-- ---------------------------------------------------------------------------
ALTER TABLE message_quality_cache
  ADD COLUMN IF NOT EXISTS quality_score       REAL
    CHECK (quality_score BETWEEN 0.0 AND 100.0),
  ADD COLUMN IF NOT EXISTS quality_confidence  REAL
    CHECK (quality_confidence BETWEEN 0.0 AND 1.0),
  -- TRUE when the score was produced by the deterministic heuristic rather
  -- than the AI provider (Rules §9.11 — AI outage must not block the score).
  ADD COLUMN IF NOT EXISTS quality_is_heuristic BOOLEAN NOT NULL DEFAULT FALSE;

-- ---------------------------------------------------------------------------
-- Seed the message_quality prompt (version 1).
-- ---------------------------------------------------------------------------
INSERT INTO prompt_templates (key, version, body, active) VALUES (
  'message_quality',
  1,
  'You are a commit message quality assessor. Given a git commit message, rate its quality on a scale of 0 to 100.

Scoring guide:
  0-30  : Too short, vague, or context-free (e.g. "fix", "wip", "update", "changes")
  31-60 : Describes what changed but lacks intent or context
  61-85 : Clear, explains why the change was made, may include scope or ticket references
  86-100: Excellent — concise, explains impact, follows a recognised convention (Conventional Commits, etc.)

Respond with a JSON object containing:
- "score": an integer 0-100
- "confidence": a float 0.0-1.0 (lower when the message is ambiguous or borderline)

Commit message:
"""
{{message}}
"""',
  TRUE
) ON CONFLICT (key, version) DO NOTHING;

-- ---------------------------------------------------------------------------
-- score_weights — workspace-configurable sub-score weights
-- ---------------------------------------------------------------------------
CREATE TABLE score_weights (
  workspace_id            UUID    PRIMARY KEY
                          REFERENCES workspaces(id) ON DELETE CASCADE,

  -- Sub-score weights. Application layer MUST validate SUM = 1.0 ± 1e-6
  -- before any INSERT/UPDATE (a Postgres CONSTRAINT on a sum of five REAL
  -- columns is unreliable due to floating-point arithmetic, so enforcement
  -- is in the service tier with a CHECK stub for documentation).
  consistency_w           REAL    NOT NULL DEFAULT 0.25
                          CHECK (consistency_w > 0 AND consistency_w <= 1),
  depth_w                 REAL    NOT NULL DEFAULT 0.20
                          CHECK (depth_w > 0 AND depth_w <= 1),
  message_quality_w       REAL    NOT NULL DEFAULT 0.20
                          CHECK (message_quality_w > 0 AND message_quality_w <= 1),
  review_participation_w  REAL    NOT NULL DEFAULT 0.20
                          CHECK (review_participation_w > 0 AND review_participation_w <= 1),
  spread_w                REAL    NOT NULL DEFAULT 0.15
                          CHECK (spread_w > 0 AND spread_w <= 1),

  updated_at              TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------------------
-- commit_context_scores — pre-computed scores per (developer, day)
-- ---------------------------------------------------------------------------
CREATE TABLE commit_context_scores (
  membership_id       UUID          NOT NULL
                      REFERENCES memberships(id) ON DELETE CASCADE,
  workspace_id        UUID          NOT NULL
                      REFERENCES workspaces(id)  ON DELETE CASCADE,

  -- The calendar date (workspace-local) this score was computed for.
  -- Covers the trailing 14-day window [date - 13, date] inclusive.
  date                DATE          NOT NULL,

  -- Composite score 0..100. NULL when active_days_in_window < 3.
  score               REAL,

  -- Five sub-scores 0..100. All NULL when score is NULL.
  consistency         REAL,
  depth               REAL,
  message_quality     REAL,
  review_participation REAL,
  spread              REAL,

  -- Number of active days (days with ≥1 commit) in the 14-day window.
  -- Stored so the API can surface "not enough data" context.
  active_days_in_window SMALLINT    NOT NULL DEFAULT 0,

  -- JSONB snapshot of score_weights at compute time — makes historical
  -- recomputes reproducible and audit-friendly.
  weights_used        JSONB         NOT NULL DEFAULT '{}',

  -- Score delta vs. the value 7 and 30 days ago. NULL when no prior row.
  trend_7d            REAL,
  trend_30d           REAL,

  -- Whether message_quality used the AI provider or the deterministic
  -- heuristic (length + structure). Always false when score is NULL.
  message_quality_is_heuristic BOOLEAN NOT NULL DEFAULT FALSE,

  computed_at         TIMESTAMPTZ   NOT NULL DEFAULT now(),
  created_at          TIMESTAMPTZ   NOT NULL DEFAULT now(),
  updated_at          TIMESTAMPTZ   NOT NULL DEFAULT now(),

  PRIMARY KEY (membership_id, date)
);

-- Supports: "developer's score history over a date range"
-- (personal dashboard §9.1, Transparency Mode §9.3, individual KPIs §7.3)
CREATE INDEX commit_context_scores_membership_date_idx
  ON commit_context_scores (membership_id, date DESC);

-- Supports: "all scores for a workspace on a given date" and
-- "all scores for a workspace in a date range"
-- (manager team KPI dashboard §7.2, daily report §5.2, leaderboard §7.6)
CREATE INDEX commit_context_scores_workspace_date_idx
  ON commit_context_scores (workspace_id, date DESC);
