-- =============================================================================
-- 0077_team_pulse_snapshots.up.sql
-- PRD Module 15.1 — Team Pulse Dashboard
--
-- Stores one pre-computed snapshot per (workspace, ISO week) representing the
-- team health for that completed week. Populated by the BullMQ repeatable job
-- teamhealth.pulse.compute which fires Monday 00:15 in each workspace's
-- configured timezone (Rules §12.9 — no hardcoded UTC offsets).
--
-- Design decisions:
--
--   Inherently aggregate — no developer names, no individual identifiers.
--   The Consent Guard (Rules §4) does NOT apply to this table. Visibility is
--   RBAC-only (all workspace roles: admin, manager, developer).
--
--   PRIMARY KEY (workspace_id, period_start) — one row per workspace per week.
--   period_start is always the Monday of the ISO week (workspace-local date).
--   UPSERT via ON CONFLICT (workspace_id, period_start) DO UPDATE ensures the
--   worker is fully idempotent (Rules §12.3, §5.2.5).
--
--   Cycle time percentiles (p50, p90) are computed over pull_requests merged
--   in the period using percentile_cont() in the worker — never recomputed
--   from raw_events at request time (Rules §10.3).
--
--   energy_score composite (0–100) and energy_band (text CHECK) are derived
--   from three weighted sub-signals in the worker (not stored separately here
--   to avoid staleness — the score IS the snapshot). Weights are code-level
--   constants, not configurable per workspace (PRD §15.1).
--
--   throughput_variation = stddev(daily_commits) / avg(daily_commits) for the
--   7 days of the period. NULL when avg_daily_commits = 0 (no commits).
--
--   wip_growth_direction compares open PR count at period start vs end:
--   > +20% → 'growing', < -20% → 'shrinking', otherwise 'stable'. NULL when
--   both endpoints are 0.
-- =============================================================================

CREATE TABLE team_pulse_snapshots (
  workspace_id            UUID          NOT NULL
                          REFERENCES workspaces(id) ON DELETE CASCADE,

  -- Monday of the ISO week this snapshot covers (workspace-local calendar date).
  -- The covered range is [period_start, period_start + 6] inclusive.
  period_start            DATE          NOT NULL,

  -- ── Energy score ─────────────────────────────────────────────────────────
  -- Composite 0–100 score. Weighted mix:
  --   40% activity_level  (commits this week vs 4-week rolling mean)
  --   30% consistency     (inverse CV of daily commits + active_members)
  --   30% collaboration   (collaboration_density vs team-size target)
  energy_score            REAL          NOT NULL
                          CHECK (energy_score BETWEEN 0 AND 100),

  energy_band             TEXT          NOT NULL
                          CHECK (energy_band IN ('low', 'moderate', 'high', 'very_high')),

  -- ── Cycle time ───────────────────────────────────────────────────────────
  -- Percentiles over pull_requests.cycle_time_seconds for PRs merged in the
  -- period. NULL when no PRs were merged in the period.
  cycle_time_p50_seconds  INTEGER,
  cycle_time_p90_seconds  INTEGER,

  -- ── Throughput ───────────────────────────────────────────────────────────
  throughput_commits      INTEGER       NOT NULL DEFAULT 0,
  throughput_merges       INTEGER       NOT NULL DEFAULT 0,

  -- stddev(daily_commits) / avg(daily_commits) for 7 days of the period.
  -- NULL when average daily commits = 0 (divide-by-zero guard).
  throughput_variation    REAL,

  -- ── Work in progress ─────────────────────────────────────────────────────
  -- Open PR count at the END of the period (period_start + 6 days, 23:59).
  wip_open_prs            INTEGER       NOT NULL DEFAULT 0,

  -- Direction compared to open PR count at START of the period.
  -- NULL when both start and end counts are 0.
  wip_growth_direction    TEXT
                          CHECK (wip_growth_direction IN ('growing', 'stable', 'shrinking')),

  -- When this snapshot was last computed (helps debug stale data).
  computed_at             TIMESTAMPTZ   NOT NULL DEFAULT now(),

  created_at              TIMESTAMPTZ   NOT NULL DEFAULT now(),
  updated_at              TIMESTAMPTZ   NOT NULL DEFAULT now(),

  PRIMARY KEY (workspace_id, period_start)
);

-- Primary access pattern: "give me N weeks of team pulse for workspace X,
-- newest first". period_start DESC ordering aligns with the GET endpoint's
-- sort order (Rules §5.5.1 — index matches the query pattern).
CREATE INDEX team_pulse_snapshots_workspace_period_idx
  ON team_pulse_snapshots (workspace_id, period_start DESC);
