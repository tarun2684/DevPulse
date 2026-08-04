-- Module 3.4 — Project Daily and Weekly Aggregates
--
-- Pre-computed per-project rollups (PRD §3.4), one row per (project,
-- period_type, period_start). Both daily and weekly cadences share one
-- table — distinguished by `period_type` — because they share an identical
-- column set and query shape; splitting would just duplicate DDL and code.
--
-- Rolls up across ALL repositories currently assigned to the project via
-- project_repos (many-to-many). A repository shared by multiple projects
-- contributes its commits/PRs to each project's aggregate independently —
-- this is intentional per PRD §3.4 ("aggregates roll up across all
-- repositories assigned to the project").
--
-- This is PROJECT-level data, not individual developer data — Rules §4.2
-- (Consent Guard) does NOT apply here. `concentration_index` reports a
-- percentage only (no name); `active_contributors` is a count. Visibility
-- is governed by RBAC (workspace membership), matching PRD §7.4 Project
-- KPIs and §7.1 dashboard project view, which are broadly visible.
--
-- Populated by the metrics.recompute_project_aggregate BullMQ worker,
-- idempotent via UPSERT on (project_id, period_type, period_start) —
-- Rules §10.3 pre-compute, §5.2.5 UPSERT.

CREATE TABLE project_aggregates (
  project_id        UUID          NOT NULL
                    REFERENCES projects(id)   ON DELETE CASCADE,
  workspace_id      UUID          NOT NULL
                    REFERENCES workspaces(id) ON DELETE CASCADE,

  -- 'daily': period_start is a single workspace-local calendar date,
  --          period_end = period_start (inclusive single-day range).
  -- 'weekly': period_start is the Monday of an ISO week (workspace-local),
  --           period_end = period_start + 6.
  period_type       TEXT          NOT NULL
                    CHECK (period_type IN ('daily', 'weekly')),
  period_start      DATE          NOT NULL,
  period_end        DATE          NOT NULL,

  -- Commit volume, summed across all of the project's repos.
  total_commits       INT         NOT NULL DEFAULT 0,
  total_lines_changed INT         NOT NULL DEFAULT 0,

  -- Distinct developers (by membership) who committed to the project in the period.
  active_contributors SMALLINT    NOT NULL DEFAULT 0,

  -- PR lifecycle counts, bucketed by the PR's lifecycle timestamp
  -- (opened_at / merged_at / closed_at respectively) falling in the period.
  prs_opened        INT           NOT NULL DEFAULT 0,
  prs_merged        INT           NOT NULL DEFAULT 0,
  prs_closed        INT           NOT NULL DEFAULT 0,

  -- Mean of pull_requests.cycle_time_seconds (opened_at -> merged_at) over
  -- PRs that merged within the period. NULL if none merged.
  avg_pr_cycle_time_seconds INT,

  -- Live snapshot (NOT period-relative): age in days of the project's
  -- single oldest currently-open PR, computed as
  -- EXTRACT(EPOCH FROM (now() - opened_at)) / 86400 at recompute time.
  -- NULL if the project has zero open PRs.
  oldest_open_pr_age_days   REAL,

  -- Counts per intent category for commits in the period — same closed-set
  -- semantics as dev_daily_aggregates.intent_distribution.
  intent_distribution JSONB       NOT NULL DEFAULT '{}',

  -- Percentage (0-100) of the period's commits authored by the single
  -- top contributor: MAX(per-author commit count) / total_commits * 100.
  -- NULL when total_commits = 0 (nothing to concentrate).
  concentration_index REAL,

  computed_at       TIMESTAMPTZ   NOT NULL DEFAULT now(),
  created_at        TIMESTAMPTZ   NOT NULL DEFAULT now(),
  updated_at        TIMESTAMPTZ   NOT NULL DEFAULT now(),

  PRIMARY KEY (project_id, period_type, period_start)
);

-- Supports: "all project aggregates for a workspace, this period_type, in
-- range X..Y" (cross-project workspace rollups, manager dashboards §7.4).
CREATE INDEX project_aggregates_workspace_period_idx
  ON project_aggregates (workspace_id, period_type, period_start);

-- Supports: "this project's aggregate history for period_type X" (project
-- KPI trend charts, velocity charts §7.4) — leftmost prefix on project_id
-- then period_type then period_start covers point lookups and range scans.
CREATE INDEX project_aggregates_project_period_idx
  ON project_aggregates (project_id, period_type, period_start DESC);
