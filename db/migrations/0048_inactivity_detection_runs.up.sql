-- Module 8.1 — Inactivity Detection (PRD §8.1, Plan Phase 9)
--
-- inactivity_detection_runs
--   Idempotency ledger for the anomaly.inactivity BullMQ worker — one row
--   per (workspace_id, membership_id, check_date). Mirrors the established
--   pattern in insight_generation_runs (migration 0025) / report_runs: a
--   replayed or retried job for the same (workspace, membership, date) is a
--   no-op rather than a duplicate anomalies row (Rules §5.2.5, §12.3 — job
--   handlers must be idempotent; the same job replayed produces the same
--   outcome and no duplicate side effects).
--
--   check_date is the workspace-local calendar date the check evaluated
--   (always "yesterday" relative to the trigger's local run time — Module 3
--   daily aggregates for that date must already be computed).
--
--   flagged=TRUE + anomaly_id populated means an anomalies row (migration
--   0045) was written for this (membership, check_date). flagged=FALSE
--   means the developer was active, suppressed (holiday/leave/non-working
--   day/PR-review-comment activity), or had not yet reached
--   anomaly_rules.inactivity_days consecutive inactive days as of this date.
--
-- Down: 0048_inactivity_detection_runs.down.sql

CREATE TABLE inactivity_detection_runs (
  workspace_id  UUID        NOT NULL REFERENCES workspaces(id)  ON DELETE CASCADE,
  membership_id UUID        NOT NULL REFERENCES memberships(id) ON DELETE CASCADE,
  check_date    DATE        NOT NULL,

  flagged       BOOLEAN     NOT NULL DEFAULT FALSE,
  -- Set only when flagged=TRUE — the anomalies row this check produced.
  -- ON DELETE SET NULL: the run record itself is retained for audit/replay
  -- history even if the anomaly row is later purged by a retention job.
  anomaly_id    UUID        REFERENCES anomalies(id) ON DELETE SET NULL,

  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),

  PRIMARY KEY (workspace_id, membership_id, check_date)
);

-- Supports: "all inactivity check runs for a workspace on date X" (operational
-- debugging / admin visibility into why a developer was or wasn't flagged).
CREATE INDEX inactivity_detection_runs_workspace_date_idx
  ON inactivity_detection_runs (workspace_id, check_date DESC);

COMMENT ON TABLE inactivity_detection_runs IS
  'Idempotency ledger for the anomaly.inactivity BullMQ worker (PRD §8.1). One row per (workspace, membership, check_date); prevents duplicate anomalies rows on job replay.';
