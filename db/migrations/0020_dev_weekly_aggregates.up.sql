-- Module 3.3 — Developer Weekly Aggregates
--
-- Pre-computed per-membership, per-week (Monday-start, workspace-local
-- timezone) rollups derived from dev_daily_aggregates (PRD §3.3). Computed
-- for ALL developers regardless of consent state — Rules §4.10.1 governs
-- READ-time visibility only (mirrors Module 3.2's compute-vs-read split).
--
-- Populated by the metrics.recompute_weekly BullMQ repeatable job, run at
-- end-of-week per workspace timezone, idempotent via UPSERT on
-- (membership_id, week_start) — Rules §10.3 pre-compute, §5.2.5 UPSERT.

CREATE TABLE dev_weekly_aggregates (
  membership_id     UUID          NOT NULL
                    REFERENCES memberships(id) ON DELETE CASCADE,
  workspace_id      UUID          NOT NULL
                    REFERENCES workspaces(id)  ON DELETE CASCADE,

  -- Monday of the ISO week, in the workspace's local timezone.
  week_start        DATE          NOT NULL,

  -- Sums across the 7 days (rolled up from dev_daily_aggregates).
  total_commits     INT           NOT NULL DEFAULT 0,
  lines_added       INT           NOT NULL DEFAULT 0,
  lines_removed     INT           NOT NULL DEFAULT 0,
  files_touched     INT           NOT NULL DEFAULT 0,
  prs_opened        INT           NOT NULL DEFAULT 0,
  prs_merged        INT           NOT NULL DEFAULT 0,
  reviews_submitted INT           NOT NULL DEFAULT 0,
  comments_made     INT           NOT NULL DEFAULT 0,

  -- Breadth — distinct repos/projects touched across the whole week
  -- (NOT a sum of daily breadth, which would double-count).
  repos_touched     SMALLINT      NOT NULL DEFAULT 0,
  projects_touched  SMALLINT      NOT NULL DEFAULT 0,

  -- Number of days in the week with any recorded activity.
  active_days       SMALLINT      NOT NULL DEFAULT 0,

  -- Averages across the week.
  avg_commit_message_length REAL,
  -- Average commits per day, computed over the 7 calendar days (not just
  -- active days) — gives a true "pace" figure comparable week to week.
  avg_daily_commits REAL          NOT NULL DEFAULT 0,

  -- Consistency score (0-100): how evenly activity was distributed across
  -- active days. Algorithm (documented in dev-weekly-aggregates.repository.ts):
  --   100 * (1 - min(1, stddev_pop(daily_commits) / mean(daily_commits)))
  -- over the 7 days' commit counts; 0 when active_days <= 1 (regularity is
  -- undefined from a single data point).
  consistency_score REAL,

  -- Local date (within the week) with the highest commit count. NULL if
  -- the developer had zero commits all week.
  busiest_day               DATE,
  most_active_repository_id UUID  REFERENCES repositories(id) ON DELETE SET NULL,
  most_active_project_id    UUID  REFERENCES projects(id)     ON DELETE SET NULL,

  -- Consecutive active days as of the end of this week, INCLUDING days that
  -- carry over from prior weeks. Holidays (holiday_calendar) and approved
  -- leave (leave_entries) do not break a streak — they are skipped entirely
  -- when walking backward from week_start + 6 (see repository for the walk).
  streak_count      SMALLINT      NOT NULL DEFAULT 0,

  -- Counts per intent category for the week — same shape/closed-set
  -- semantics as dev_daily_aggregates.intent_distribution, summed across
  -- the 7 days.
  intent_distribution JSONB       NOT NULL DEFAULT '{}',

  computed_at       TIMESTAMPTZ   NOT NULL DEFAULT now(),
  created_at        TIMESTAMPTZ   NOT NULL DEFAULT now(),
  updated_at        TIMESTAMPTZ   NOT NULL DEFAULT now(),

  PRIMARY KEY (membership_id, week_start)
);

-- Supports: "all weekly aggregates for a workspace in week X / range Y..Z"
-- (team/project rollups, manager weekly digest in Module 6).
CREATE INDEX dev_weekly_aggregates_workspace_week_idx
  ON dev_weekly_aggregates (workspace_id, week_start);

-- Supports: "this developer's weekly aggregates over a range" (personal
-- dashboard 9.1, weekly narrative 6.3, individual KPIs 7.3) — leftmost
-- prefix on membership_id then week_start covers point lookups and ranges.
CREATE INDEX dev_weekly_aggregates_membership_week_idx
  ON dev_weekly_aggregates (membership_id, week_start DESC);
