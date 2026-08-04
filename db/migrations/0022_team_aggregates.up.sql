-- Module 3.5 — Team Daily and Weekly Aggregates
--
-- Pre-computed workspace-level rollups (PRD §3.5), one row per
-- (workspace_id, period_type, period_start). Both daily and weekly cadences
-- share one table (same column set, same query shape), distinguished by
-- `period_type`. Matches the single-table pattern used in 0021 for projects.
--
-- This is WORKSPACE-LEVEL (team) data — strictly anonymous, no developer
-- names anywhere. Rules §4.2 (Consent Guard) does NOT apply. Visibility is
-- RBAC-only (manager/admin read access, matching PRD §7.2 Team KPIs and
-- §15.1 Team Pulse Dashboard).
--
-- Populated by the metrics.recompute_team_aggregate BullMQ worker,
-- idempotent via UPSERT on (workspace_id, period_type, period_start) —
-- Rules §5.2.5, §10.3. Source: commits + pull_requests + pr_reviews +
-- dev_daily_aggregates (pre-computed per-member activity flags).
--
-- Derived metrics:
--
--   bus_factor
--     Number of members responsible for ≥ 80% of the period's commits.
--     Computed via SQL window function: sort authors by commit count DESC,
--     accumulate cumulative share, count the rows needed to reach 80%.
--     NULL when total_commits = 0 (no commits → no bus-factor signal).
--
--   collaboration_density
--     Count of distinct (reviewer, author) pairs from pr_reviews in the
--     period where reviewer_membership_id != author_membership_id and both
--     are non-null. Measures cross-member review relationships (PRD §3.5).
--     NULL when no cross-member review activity in the period.
--
--   pr_merge_rate
--     prs_merged / prs_opened for the period. NULL when prs_opened = 0.
--     Both counts use the same timezone-aware date bucketing as 3.4.
--
--   avg_pr_cycle_time_seconds
--     Mean opened_at → merged_at duration (pull_requests.cycle_time_seconds)
--     over PRs merged within the period. NULL if none merged.
--
--   active_members_count
--     Members with status='active' who had ≥1 commit, PR, review, or comment
--     in the period (derived from dev_daily_aggregates pre-computed rows).
--
--   inactive_members_count
--     total active memberships - active_members_count. Reflects members who
--     were "on the team" but had zero activity in the period.

CREATE TABLE team_aggregates (
  workspace_id    UUID          NOT NULL
                  REFERENCES workspaces(id) ON DELETE CASCADE,

  -- 'daily': period_start is a single workspace-local calendar date,
  --          period_end = period_start (inclusive single-day range).
  -- 'weekly': period_start is the Monday of an ISO week (workspace-local),
  --           period_end = period_start + 6.
  period_type     TEXT          NOT NULL
                  CHECK (period_type IN ('daily', 'weekly')),
  period_start    DATE          NOT NULL,
  period_end      DATE          NOT NULL,

  -- Commit and line volume, summed across all workspace repos.
  total_commits        INT      NOT NULL DEFAULT 0,
  total_lines_changed  INT      NOT NULL DEFAULT 0,

  -- Active / inactive member split for the period.
  active_members_count   SMALLINT NOT NULL DEFAULT 0,
  inactive_members_count SMALLINT NOT NULL DEFAULT 0,

  -- Number of members whose commits account for ≥80% of the period total.
  -- NULL when total_commits = 0.
  bus_factor      SMALLINT,

  -- Count of distinct (reviewer, author) cross-member review pairs.
  -- NULL when no cross-member reviews in the period.
  collaboration_density INT,

  -- prs_merged / prs_opened for the period. NULL when prs_opened = 0.
  pr_merge_rate   REAL,

  -- Mean opened_at→merged_at seconds over PRs merged in the period.
  -- NULL if no PRs merged.
  avg_pr_cycle_time_seconds INT,

  computed_at     TIMESTAMPTZ   NOT NULL DEFAULT now(),
  created_at      TIMESTAMPTZ   NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ   NOT NULL DEFAULT now(),

  PRIMARY KEY (workspace_id, period_type, period_start)
);

-- Supports: "this workspace's team aggregate history for one period_type"
-- (trend charts, PRD §7.2 Team KPIs velocity chart, §15.1 Team Pulse).
-- Leftmost prefix on workspace_id then period_type covers point lookups and
-- ordered range scans (newest-first pagination).
CREATE INDEX team_aggregates_workspace_period_idx
  ON team_aggregates (workspace_id, period_type, period_start DESC);

-- Supports: "all workspaces' aggregates for a given period_type + start"
-- (admin cross-workspace analytics / internal tooling — rare but cheap).
CREATE INDEX team_aggregates_period_type_start_idx
  ON team_aggregates (period_type, period_start);
