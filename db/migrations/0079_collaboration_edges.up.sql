-- Module 15.2 — Collaboration Graph (PRD §15.2, Plan Phase 9)
--
-- collaboration_edges
--   Pre-computed directed graph of reviewer → PR-author review relationships,
--   one row per (workspace, week, reviewer, author) pair.  Computed by the
--   teamhealth.collab.compute BullMQ worker every Monday 00:20 workspace-tz
--   (immediately after teamhealth.pulse.compute at 00:15).
--
--   subject_type is always 'developer' for both reviewer and author, so
--   ConsentGuard projection applies to every node in the graph when the
--   endpoint is called.
--
--   avg_review_response_seconds — mean of (submitted_at - opened_at) across
--   all reviews in this edge's period, cast to INTEGER seconds.  NULL when
--   all reviews in the edge have no meaningful opened_at available.
--
--   source: pr_reviews JOIN pull_requests, grouped by
--   (reviewer_membership_id, author_membership_id) per week.
--
-- Deduplication: ON CONFLICT (workspace_id, period_start,
--   reviewer_membership_id, author_membership_id) DO UPDATE
--   → safe to replay; the worker is idempotent (Rules §12.3).
--
-- Down: 0079_collaboration_edges.down.sql

CREATE TABLE collaboration_edges (
  workspace_id              UUID        NOT NULL
                            REFERENCES workspaces(id) ON DELETE CASCADE,
  period_start              DATE        NOT NULL,

  reviewer_membership_id    UUID        NOT NULL
                            REFERENCES memberships(id) ON DELETE CASCADE,
  author_membership_id      UUID        NOT NULL
                            REFERENCES memberships(id) ON DELETE CASCADE,

  review_count              INTEGER     NOT NULL DEFAULT 0,
  avg_review_response_seconds INTEGER   NULL,

  computed_at               TIMESTAMPTZ NOT NULL DEFAULT now(),

  PRIMARY KEY (workspace_id, period_start, reviewer_membership_id, author_membership_id),

  -- A reviewer cannot be their own author on the same PR (matches the query
  -- filter AND enforced at the schema level for correctness).
  CONSTRAINT collab_edges_no_self_review
    CHECK (reviewer_membership_id != author_membership_id)
);

-- Primary query path: all edges for a workspace in a date range (GET endpoint).
CREATE INDEX collaboration_edges_workspace_period_idx
  ON collaboration_edges (workspace_id, period_start DESC);

-- Secondary path: "who reviewed <reviewer>'s PRs" / "who did <author> review"
-- — used for silo and bottleneck analysis within the service.
CREATE INDEX collaboration_edges_reviewer_idx
  ON collaboration_edges (workspace_id, period_start DESC, reviewer_membership_id);

CREATE INDEX collaboration_edges_author_idx
  ON collaboration_edges (workspace_id, period_start DESC, author_membership_id);

COMMENT ON TABLE collaboration_edges IS
  'Pre-computed directed reviewer→author graph per workspace per week (PRD §15.2). '
  'Populated by teamhealth.collab.compute BullMQ worker Monday 00:20 workspace-tz.';

COMMENT ON COLUMN collaboration_edges.period_start IS
  'Monday of the ISO week these edges cover (workspace-local date).';

COMMENT ON COLUMN collaboration_edges.review_count IS
  'Total PR reviews submitted by reviewer_membership_id on PRs authored by '
  'author_membership_id within the period (one review event per submitted_at row).';

COMMENT ON COLUMN collaboration_edges.avg_review_response_seconds IS
  'Mean seconds from PR opened_at to review submitted_at for this reviewer–author '
  'pair in the period.  NULL when the data is unavailable.';
