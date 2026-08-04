-- =============================================================================
-- 0013_normalized_events.up.sql
-- PRD Module 2.2 — Event Types Captured (normalization layer)
--
-- This migration creates the normalized event storage layer that sits above
-- raw_events.  The normalization worker (ingestion.normalize) reads from
-- raw_events, resolves identity, applies exclusion rules, maps platform-
-- specific fields to the unified schema, and writes here.
--
-- Tables:
--
--   normalized_events  — one row per captured platform event after dedup,
--                        identity resolution, and timezone adjustment.
--                        The authoritative record for all metric computation.
--
--   commits            — commit-level metadata extracted from push events.
--                        Line counts, file counts, branch target, intent tag,
--                        issue references.  One row per commit (not per push).
--
--   pull_requests      — PR / MR lifecycle.  Upserted on every state change
--                        so the row reflects the current state.
--
--   pr_reviews         — one row per review submission (approved / changes
--                        requested / commented).
--
--   pr_comments        — one row per PR/MR comment added.
--
--   branch_events      — branch created / deleted events.
--
--   tag_events         — tag created events.
--
--   unresolved_authors — git author identifiers that could not be mapped to
--                        a workspace membership.  Admin can link them from
--                        the settings page.
--
-- Design decisions:
--
--   normalized_events is the single source of truth for all metrics.
--   The event-specific tables (commits, pull_requests, etc.) are foreign-
--   key children of normalized_events so they can always be traced back.
--
--   No source code content is stored anywhere — enforced upstream by
--   payload-stripper.ts before raw_events, and never extracted here.
--
--   Issue reference detection:
--   commit_issue_refs stores structured (tracker, issue_number) pairs
--   extracted by regex from commit messages.  The regex matches:
--   "fixes #N", "closes #N", "resolves #N" (case-insensitive, with
--   optional "gh-N" for GitHub and "!N" for GitLab MR references).
--
--   Deduplication:
--   normalized_events has a unique index on (repository_id, platform_event_id)
--   so replayed webhook deliveries produce ON CONFLICT DO NOTHING, and the
--   worker is fully idempotent.
--
--   Consent enforcement:
--   author_membership_id is nullable — NULL means unresolved author.
--   When consent_state = 'paused', the normalization worker drops the event
--   before inserting into normalized_events (Rules §4.5.1).
--   Queries on these tables must pass through ConsentGuard before returning
--   individual developer data (Rules §4.2).
--
-- Depends on:
--   0001_core_platform.up.sql     — users, memberships, audit_log
--   0002_workspace_consent.up.sql — workspaces
--   0005_git_integrations.up.sql  — integrations
--   0006_repository_selection.up.sql — repositories
--   0011_data_storage_rules.up.sql — raw_events
--
-- Down: 0013_normalized_events.down.sql
-- =============================================================================

-- =============================================================================
-- NORMALIZED_EVENTS
-- =============================================================================
CREATE TABLE normalized_events (
  id                    UUID          PRIMARY KEY DEFAULT gen_random_uuid(),

  workspace_id          UUID          NOT NULL
                        REFERENCES workspaces(id)    ON DELETE CASCADE,
  repository_id         UUID          NOT NULL
                        REFERENCES repositories(id)  ON DELETE CASCADE,
  integration_id        UUID          NOT NULL
                        REFERENCES integrations(id)  ON DELETE CASCADE,

  -- The resolved workspace member who authored this event.
  -- NULL when the git identity could not be matched to a membership
  -- (logged in unresolved_authors for admin action).
  author_membership_id  UUID
                        REFERENCES memberships(id)   ON DELETE SET NULL,

  -- Platform's own delivery ID for this event (idempotency key).
  -- Sourced from raw_events.platform_event_id.
  platform_event_id     TEXT          NOT NULL,

  -- Internal event type — the closed set DevPulse tracks.
  -- Mirrors the CHECK constraint in raw_events.event_type but is validated
  -- again here after normalization to ensure consistency.
  event_type            TEXT          NOT NULL
                        CHECK (event_type IN (
                          'push',
                          'force_push',
                          'pr_opened',   'pr_updated',   'pr_merged',   'pr_closed',
                          'pr_review',   'pr_comment',
                          'mr_opened',   'mr_updated',   'mr_merged',   'mr_closed',
                          'mr_review',   'mr_comment',
                          'branch_created', 'branch_deleted',
                          'tag_created'
                        )),

  -- Timestamp of the event on the platform (normalized to UTC).
  occurred_at           TIMESTAMPTZ   NOT NULL,

  -- Calendar date in the workspace's local timezone (precomputed for
  -- date-bucketed aggregates — avoids repeated timezone arithmetic at query time).
  occurred_local_date   DATE          NOT NULL,

  -- Back-reference to the raw payload (for audit, reprocessing, debugging).
  -- Points to raw_events.id — NOT a FK (raw_events has no FK constraints
  -- for performance reasons; see migration 0011 header).
  raw_event_id          BIGINT        NOT NULL,

  created_at            TIMESTAMPTZ   NOT NULL DEFAULT now()
);

-- ── Deduplication index ────────────────────────────────────────────────────
-- Unique per (repository, platform delivery ID).
-- ON CONFLICT DO NOTHING in the insert query makes the worker idempotent.
CREATE UNIQUE INDEX normalized_events_dedup_uidx
  ON normalized_events (repository_id, platform_event_id);

-- ── Workspace × date (most common aggregate query pattern) ────────────────
CREATE INDEX normalized_events_workspace_date_idx
  ON normalized_events (workspace_id, occurred_local_date DESC);

-- ── Per-repository event listing (sync-status, metrics) ──────────────────
CREATE INDEX normalized_events_repo_date_idx
  ON normalized_events (repository_id, occurred_at DESC);

-- ── Author-scoped queries (developer daily aggregates) ───────────────────
CREATE INDEX normalized_events_author_date_idx
  ON normalized_events (author_membership_id, occurred_local_date DESC)
  WHERE author_membership_id IS NOT NULL;

-- ── Force-push fast path (anomaly detection) ─────────────────────────────
CREATE INDEX normalized_events_force_push_idx
  ON normalized_events (workspace_id, occurred_at DESC)
  WHERE event_type = 'force_push';

-- =============================================================================
-- COMMITS
-- One row per individual commit extracted from push / force_push events.
-- A single push event can contain multiple commits — each gets its own row.
-- =============================================================================
CREATE TABLE commits (
  id                    UUID          PRIMARY KEY DEFAULT gen_random_uuid(),

  -- Each commit belongs to one normalized push event.
  normalized_event_id   UUID          NOT NULL
                        REFERENCES normalized_events(id) ON DELETE CASCADE,

  -- The author membership — may differ from the push event author if
  -- multiple committers are in one push.
  author_membership_id  UUID
                        REFERENCES memberships(id) ON DELETE SET NULL,

  workspace_id          UUID          NOT NULL
                        REFERENCES workspaces(id) ON DELETE CASCADE,
  repository_id         UUID          NOT NULL
                        REFERENCES repositories(id) ON DELETE CASCADE,

  -- Platform commit identifier (SHA-1 / SHA-256)
  sha                   TEXT          NOT NULL,

  -- Commit message length in characters (not the message itself — Rules §5.7.1)
  message_length        SMALLINT      NOT NULL DEFAULT 0,

  -- Git diff statistics (metadata only — no code content)
  lines_added           INT           NOT NULL DEFAULT 0,
  lines_removed         INT           NOT NULL DEFAULT 0,
  files_added           SMALLINT      NOT NULL DEFAULT 0,
  files_modified        SMALLINT      NOT NULL DEFAULT 0,
  files_deleted         SMALLINT      NOT NULL DEFAULT 0,
  files_renamed         SMALLINT      NOT NULL DEFAULT 0,

  -- Hour of day (0–23) in workspace local timezone — for active-hours heatmap
  commit_hour           SMALLINT      NOT NULL
                        CHECK (commit_hour BETWEEN 0 AND 23),

  -- Day of week (1=Mon … 7=Sun, ISO 8601) — for working-pattern analysis
  commit_dow            SMALLINT      NOT NULL
                        CHECK (commit_dow BETWEEN 1 AND 7),

  -- Branch classification derived from the push ref
  -- 'main' matches: main, master
  -- 'release' matches: release/*, hotfix/*, v*
  -- 'feature' matches: feature/*, feat/*
  -- 'hotfix' matches: hotfix/*
  -- 'other' for anything else
  branch_target         TEXT          NOT NULL DEFAULT 'other'
                        CHECK (branch_target IN ('main', 'release', 'feature', 'hotfix', 'other')),

  -- AI-assigned commit intent classification (populated by ingestion.classify job)
  intent_tag            TEXT
                        CHECK (intent_tag IN ('feature', 'bugfix', 'refactor', 'test', 'docs', 'chore')),
  intent_confidence     REAL,                              -- 0.0–1.0
  intent_low_confidence BOOLEAN       NOT NULL DEFAULT FALSE,

  -- Admin can override AI classification; the correction is stored for tuning
  intent_overridden_by  UUID          REFERENCES users(id) ON DELETE SET NULL,
  intent_override_at    TIMESTAMPTZ,

  -- Whether the commit message contains an issue reference (fixes/closes/resolves #N)
  has_issue_ref         BOOLEAN       NOT NULL DEFAULT FALSE,

  -- Whether this commit is a force-push event (flagged for anomaly detection)
  is_force_push         BOOLEAN       NOT NULL DEFAULT FALSE,

  -- Whether this commit is a revert (detected by "Revert " prefix or git revert SHA)
  is_revert             BOOLEAN       NOT NULL DEFAULT FALSE,

  -- Timestamp of the commit itself (authoredDate from the platform)
  committed_at          TIMESTAMPTZ   NOT NULL,

  created_at            TIMESTAMPTZ   NOT NULL DEFAULT now()
);

-- Unique per (repo, SHA) — a commit SHA is globally unique within a repo
CREATE UNIQUE INDEX commits_repo_sha_uidx
  ON commits (repository_id, sha);

CREATE INDEX commits_event_idx
  ON commits (normalized_event_id);

CREATE INDEX commits_author_date_idx
  ON commits (author_membership_id, committed_at DESC)
  WHERE author_membership_id IS NOT NULL;

CREATE INDEX commits_workspace_date_idx
  ON commits (workspace_id, committed_at DESC);

-- =============================================================================
-- COMMIT_ISSUE_REFS
-- Structured issue references extracted from commit messages.
-- A commit can reference multiple issues.
-- =============================================================================
CREATE TABLE commit_issue_refs (
  id            UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  commit_id     UUID        NOT NULL REFERENCES commits(id) ON DELETE CASCADE,
  workspace_id  UUID        NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,

  -- The keyword that triggered the match ('fixes', 'closes', 'resolves')
  keyword       TEXT        NOT NULL
                CHECK (keyword IN ('fixes', 'closes', 'resolves')),

  -- The raw issue reference as it appeared in the message (e.g. '#123', 'gh-123')
  raw_ref       TEXT        NOT NULL,

  -- Numeric issue number (NULL when the pattern matched a non-numeric ref)
  issue_number  INT,

  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX commit_issue_refs_commit_idx
  ON commit_issue_refs (commit_id);

CREATE INDEX commit_issue_refs_workspace_idx
  ON commit_issue_refs (workspace_id);

-- =============================================================================
-- PULL_REQUESTS
-- One row per PR/MR across its lifecycle.  Upserted on every state-change event.
-- =============================================================================
CREATE TABLE pull_requests (
  id                    UUID          PRIMARY KEY DEFAULT gen_random_uuid(),

  workspace_id          UUID          NOT NULL
                        REFERENCES workspaces(id)    ON DELETE CASCADE,
  repository_id         UUID          NOT NULL
                        REFERENCES repositories(id)  ON DELETE CASCADE,

  -- Platform's own PR/MR number (not UUID — GitHub uses integers)
  external_id           TEXT          NOT NULL,

  -- Author may be unresolved (NULL) if identity not mapped yet
  author_membership_id  UUID
                        REFERENCES memberships(id)   ON DELETE SET NULL,

  -- PR title — stored for display in reports and anomaly alerts
  -- (not considered source code — PRD does not restrict PR titles)
  title                 TEXT          NOT NULL,

  -- Current lifecycle state of the PR
  state                 TEXT          NOT NULL
                        CHECK (state IN ('open', 'merged', 'closed')),

  -- PR size in lines (added + removed) — populated when available in the payload
  lines_added           INT           NOT NULL DEFAULT 0,
  lines_removed         INT           NOT NULL DEFAULT 0,

  -- Draft flag (GitHub supports draft PRs)
  is_draft              BOOLEAN       NOT NULL DEFAULT FALSE,

  -- Timestamps
  opened_at             TIMESTAMPTZ   NOT NULL,
  updated_at_platform   TIMESTAMPTZ,    -- platform's own updated_at
  merged_at             TIMESTAMPTZ,
  closed_at             TIMESTAMPTZ,

  -- Cycle time in seconds from opened_at to merged_at (NULL until merged)
  cycle_time_seconds    INT,

  -- Count of review rounds (incremented on each review submission)
  review_cycles         INT           NOT NULL DEFAULT 0,

  -- Was this PR ever reviewed before merge?
  was_reviewed          BOOLEAN       NOT NULL DEFAULT FALSE,

  -- Flag: PR was merged without any prior review (process risk anomaly)
  merged_without_review BOOLEAN       NOT NULL DEFAULT FALSE,

  -- Head and base branches (metadata for branch classification)
  head_branch           TEXT,
  base_branch           TEXT,

  -- Back-ref to the most recent normalized event that touched this PR
  last_normalized_event_id UUID
                        REFERENCES normalized_events(id) ON DELETE SET NULL,

  created_at            TIMESTAMPTZ   NOT NULL DEFAULT now(),
  updated_at            TIMESTAMPTZ   NOT NULL DEFAULT now(),

  UNIQUE (repository_id, external_id)
);

CREATE INDEX pull_requests_workspace_state_idx
  ON pull_requests (workspace_id, state, opened_at DESC);

CREATE INDEX pull_requests_author_idx
  ON pull_requests (author_membership_id, opened_at DESC)
  WHERE author_membership_id IS NOT NULL;

CREATE INDEX pull_requests_open_age_idx
  ON pull_requests (workspace_id, opened_at ASC)
  WHERE state = 'open';

-- =============================================================================
-- PR_REVIEWS
-- One row per review submission (approved / changes_requested / commented / dismissed).
-- =============================================================================
CREATE TABLE pr_reviews (
  id                    UUID          PRIMARY KEY DEFAULT gen_random_uuid(),

  pr_id                 UUID          NOT NULL
                        REFERENCES pull_requests(id) ON DELETE CASCADE,
  workspace_id          UUID          NOT NULL
                        REFERENCES workspaces(id)    ON DELETE CASCADE,

  normalized_event_id   UUID
                        REFERENCES normalized_events(id) ON DELETE SET NULL,

  -- The reviewer — NULL when identity could not be resolved
  reviewer_membership_id UUID
                        REFERENCES memberships(id)   ON DELETE SET NULL,

  -- Platform's own review ID (for deduplication on replay)
  external_review_id    TEXT,

  -- Review verdict
  verdict               TEXT
                        CHECK (verdict IN (
                          'approved', 'changes_requested', 'commented', 'dismissed'
                        )),

  submitted_at          TIMESTAMPTZ   NOT NULL,
  created_at            TIMESTAMPTZ   NOT NULL DEFAULT now()
);

-- Dedup on external review ID within a PR
CREATE UNIQUE INDEX pr_reviews_external_dedup_uidx
  ON pr_reviews (pr_id, external_review_id)
  WHERE external_review_id IS NOT NULL;

CREATE INDEX pr_reviews_pr_id_idx
  ON pr_reviews (pr_id);

CREATE INDEX pr_reviews_workspace_date_idx
  ON pr_reviews (workspace_id, submitted_at DESC);

CREATE INDEX pr_reviews_reviewer_idx
  ON pr_reviews (reviewer_membership_id, submitted_at DESC)
  WHERE reviewer_membership_id IS NOT NULL;

-- =============================================================================
-- PR_COMMENTS
-- One row per inline or general comment on a PR/MR.
-- =============================================================================
CREATE TABLE pr_comments (
  id                    UUID          PRIMARY KEY DEFAULT gen_random_uuid(),

  pr_id                 UUID          NOT NULL
                        REFERENCES pull_requests(id) ON DELETE CASCADE,
  workspace_id          UUID          NOT NULL
                        REFERENCES workspaces(id)    ON DELETE CASCADE,

  normalized_event_id   UUID
                        REFERENCES normalized_events(id) ON DELETE SET NULL,

  -- The commenter — NULL when identity could not be resolved
  commenter_membership_id UUID
                        REFERENCES memberships(id)   ON DELETE SET NULL,

  -- Platform's own comment ID (for deduplication on replay)
  external_comment_id   TEXT,

  -- Comment type distinguishes general PR comments from inline code review notes
  comment_type          TEXT          NOT NULL DEFAULT 'general'
                        CHECK (comment_type IN ('general', 'inline', 'review_note')),

  commented_at          TIMESTAMPTZ   NOT NULL,
  created_at            TIMESTAMPTZ   NOT NULL DEFAULT now()
);

-- Dedup on external comment ID within a PR
CREATE UNIQUE INDEX pr_comments_external_dedup_uidx
  ON pr_comments (pr_id, external_comment_id)
  WHERE external_comment_id IS NOT NULL;

CREATE INDEX pr_comments_pr_id_idx
  ON pr_comments (pr_id);

CREATE INDEX pr_comments_workspace_date_idx
  ON pr_comments (workspace_id, commented_at DESC);

CREATE INDEX pr_comments_commenter_idx
  ON pr_comments (commenter_membership_id, commented_at DESC)
  WHERE commenter_membership_id IS NOT NULL;

-- =============================================================================
-- BRANCH_EVENTS
-- Records for branch_created and branch_deleted events.
-- =============================================================================
CREATE TABLE branch_events (
  id                    UUID          PRIMARY KEY DEFAULT gen_random_uuid(),

  normalized_event_id   UUID          NOT NULL
                        REFERENCES normalized_events(id) ON DELETE CASCADE,
  workspace_id          UUID          NOT NULL
                        REFERENCES workspaces(id)    ON DELETE CASCADE,
  repository_id         UUID          NOT NULL
                        REFERENCES repositories(id)  ON DELETE CASCADE,

  actor_membership_id   UUID
                        REFERENCES memberships(id)   ON DELETE SET NULL,

  -- 'created' or 'deleted'
  action                TEXT          NOT NULL
                        CHECK (action IN ('created', 'deleted')),

  -- The full branch name
  branch_name           TEXT          NOT NULL,

  occurred_at           TIMESTAMPTZ   NOT NULL,
  created_at            TIMESTAMPTZ   NOT NULL DEFAULT now()
);

CREATE INDEX branch_events_workspace_date_idx
  ON branch_events (workspace_id, occurred_at DESC);

CREATE INDEX branch_events_repo_idx
  ON branch_events (repository_id, occurred_at DESC);

-- =============================================================================
-- TAG_EVENTS
-- Records for tag_created events.
-- =============================================================================
CREATE TABLE tag_events (
  id                    UUID          PRIMARY KEY DEFAULT gen_random_uuid(),

  normalized_event_id   UUID          NOT NULL
                        REFERENCES normalized_events(id) ON DELETE CASCADE,
  workspace_id          UUID          NOT NULL
                        REFERENCES workspaces(id)    ON DELETE CASCADE,
  repository_id         UUID          NOT NULL
                        REFERENCES repositories(id)  ON DELETE CASCADE,

  actor_membership_id   UUID
                        REFERENCES memberships(id)   ON DELETE SET NULL,

  tag_name              TEXT          NOT NULL,
  -- The commit SHA the tag points to
  target_sha            TEXT,

  occurred_at           TIMESTAMPTZ   NOT NULL,
  created_at            TIMESTAMPTZ   NOT NULL DEFAULT now()
);

CREATE INDEX tag_events_workspace_date_idx
  ON tag_events (workspace_id, occurred_at DESC);

-- =============================================================================
-- UNRESOLVED_AUTHORS
-- Git author identifiers (email or username) that could not be matched to
-- a workspace membership.  Admin links them via settings.
-- =============================================================================
CREATE TABLE unresolved_authors (
  id              UUID          PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id    UUID          NOT NULL
                  REFERENCES workspaces(id) ON DELETE CASCADE,

  -- 'github' or 'gitlab'
  platform        TEXT          NOT NULL
                  CHECK (platform IN ('github', 'gitlab')),

  -- The raw identifier — email address or platform username
  raw_identifier  TEXT          NOT NULL,

  -- Number of events attributed to this unresolved identity
  event_count     INT           NOT NULL DEFAULT 1,

  first_seen      TIMESTAMPTZ   NOT NULL DEFAULT now(),
  last_seen       TIMESTAMPTZ   NOT NULL DEFAULT now(),

  UNIQUE (workspace_id, platform, raw_identifier)
);

CREATE INDEX unresolved_authors_workspace_idx
  ON unresolved_authors (workspace_id);

-- Fast lookup: find the most-seen unresolved authors for admin attention
CREATE INDEX unresolved_authors_event_count_idx
  ON unresolved_authors (workspace_id, event_count DESC);

-- =============================================================================
-- FORCE_PUSH_EVENTS
-- Separate audit table for force pushes to protected branches.
-- Force pushes are captured both in normalized_events (event_type = 'force_push')
-- and here for fast anomaly-detection queries.
-- =============================================================================
CREATE TABLE force_push_events (
  id                    UUID          PRIMARY KEY DEFAULT gen_random_uuid(),

  normalized_event_id   UUID          NOT NULL
                        REFERENCES normalized_events(id) ON DELETE CASCADE,
  workspace_id          UUID          NOT NULL
                        REFERENCES workspaces(id)    ON DELETE CASCADE,
  repository_id         UUID          NOT NULL
                        REFERENCES repositories(id)  ON DELETE CASCADE,

  actor_membership_id   UUID
                        REFERENCES memberships(id)   ON DELETE SET NULL,

  -- The branch that was force-pushed
  branch_name           TEXT          NOT NULL,

  -- Whether this branch is a protected branch (main, master, release/*)
  is_protected_branch   BOOLEAN       NOT NULL DEFAULT FALSE,

  -- SHA before and after the force push (metadata only)
  sha_before            TEXT,
  sha_after             TEXT,

  occurred_at           TIMESTAMPTZ   NOT NULL,
  created_at            TIMESTAMPTZ   NOT NULL DEFAULT now()
);

CREATE INDEX force_push_events_workspace_date_idx
  ON force_push_events (workspace_id, occurred_at DESC);

-- Fast path for anomaly detection worker (protected branch force pushes only)
CREATE INDEX force_push_events_protected_idx
  ON force_push_events (workspace_id, occurred_at DESC)
  WHERE is_protected_branch = TRUE;
