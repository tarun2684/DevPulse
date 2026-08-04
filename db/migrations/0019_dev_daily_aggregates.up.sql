-- Module 3.2 — Developer Daily Aggregates
--
-- Pre-computed per-membership, per-local-date rollups of commit, PR, review,
-- and comment activity (PRD §3.2). Computed for ALL developers regardless of
-- consent state — Rules §4.10.1 (privacy by default) governs READ-time
-- visibility only; the compute layer must see everything to produce correct
-- team/project aggregates downstream (Module 3.4/3.5 read from this table).
--
-- Populated by the metrics.recompute_daily BullMQ worker, idempotent via
-- UPSERT on (membership_id, date) — replaying the same job overwrites with
-- freshly computed totals (true idempotency, not duplicate-guarding).
--
-- Rules §10.3: heavy aggregates are pre-computed by workers and stored;
-- never recomputed from raw_events at request time.

CREATE TABLE dev_daily_aggregates (
  membership_id     UUID          NOT NULL
                    REFERENCES memberships(id) ON DELETE CASCADE,
  workspace_id      UUID          NOT NULL
                    REFERENCES workspaces(id)  ON DELETE CASCADE,

  -- Calendar date in the workspace's local timezone (matches
  -- normalized_events.occurred_local_date — the bucketing key).
  date              DATE          NOT NULL,

  -- Commit volume metrics
  total_commits     INT           NOT NULL DEFAULT 0,
  lines_added       INT           NOT NULL DEFAULT 0,
  lines_removed     INT           NOT NULL DEFAULT 0,
  files_touched     INT           NOT NULL DEFAULT 0,

  -- Breadth metrics — distinct repos / projects touched that day
  repos_touched     SMALLINT      NOT NULL DEFAULT 0,
  projects_touched  SMALLINT      NOT NULL DEFAULT 0,

  -- Active working window — first to last commit timestamp that day (PRD §3.2).
  -- NULL when the developer had zero commits that day (PR/review/comment-only days).
  first_commit_at   TIMESTAMPTZ,
  last_commit_at    TIMESTAMPTZ,

  -- PR and review activity
  prs_opened        INT           NOT NULL DEFAULT 0,
  prs_merged        INT           NOT NULL DEFAULT 0,
  reviews_submitted INT           NOT NULL DEFAULT 0,
  comments_made     INT           NOT NULL DEFAULT 0,

  -- Average commit message length (characters) for the day — NULL if no commits.
  avg_commit_message_length REAL,

  -- Counts per intent category for the day, e.g.
  -- {"feature": 3, "bugfix": 1, "refactor": 0, "test": 0, "docs": 0, "chore": 1}
  -- Keys are the closed set from commits.intent_tag; commits with a NULL
  -- intent_tag (not yet classified) are tracked under "unclassified".
  intent_distribution JSONB       NOT NULL DEFAULT '{}',

  computed_at       TIMESTAMPTZ   NOT NULL DEFAULT now(),
  created_at        TIMESTAMPTZ   NOT NULL DEFAULT now(),
  updated_at        TIMESTAMPTZ   NOT NULL DEFAULT now(),

  PRIMARY KEY (membership_id, date)
);

-- Supports: "all daily aggregates for a workspace on date X / in range Y..Z"
-- (team/project rollups in Module 3.4/3.5, manager daily digest in Module 5).
CREATE INDEX dev_daily_aggregates_workspace_date_idx
  ON dev_daily_aggregates (workspace_id, date);

-- Supports: "this developer's daily aggregates over a date range"
-- (personal dashboard Module 9.1, individual KPIs Module 7.3) — leftmost
-- prefix on membership_id then date covers both point lookups and ranges.
CREATE INDEX dev_daily_aggregates_membership_date_idx
  ON dev_daily_aggregates (membership_id, date DESC);
