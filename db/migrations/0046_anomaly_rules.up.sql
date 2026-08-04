-- Module 8.5 — Anomaly Notification: workspace-configurable thresholds
-- (PRD §8.5, "workspace admin can customize anomaly_rules.immediate_alert_types
-- to promote additional warning-tier types to immediate routing").
--
-- anomaly_rules
--   One row per workspace (1:1, primary key = workspace_id). Holds the
--   tunable thresholds consumed by Module 8.1-8.4 detectors and the §8.5
--   routing engine's immediate_alert_types promotion list.
--
--   immediate_alert_types is a TEXT[] subset of the anomalies.type CHECK
--   values (migration 0045) — Zod validates membership at the API boundary
--   (Rules §5.3.1, no raw user-supplied SQL identifiers); the column itself
--   has no DB-level CHECK against the enum because Postgres cannot constrain
--   array element membership against another table's CHECK list without a
--   trigger, and the API is the single write path for this column.
--
--   Default immediate_alert_types matches PRD §8.5 examples: force_push
--   (8.2, critical by definition) and pr_merged_without_review (8.3, listed
--   explicitly as a default immediate_alert_type in the PRD).
--
-- Backfill: insert a default-configured row for every existing workspace
-- (idempotent), mirroring the workspace_flags pattern (migration 0044).
--
-- Down: 0046_anomaly_rules.down.sql

CREATE TABLE anomaly_rules (
  workspace_id            UUID            PRIMARY KEY
                          REFERENCES workspaces(id) ON DELETE CASCADE,

  inactivity_days         SMALLINT        NOT NULL DEFAULT 2
                          CHECK (inactivity_days BETWEEN 1 AND 7),

  pr_stale_hours          SMALLINT        NOT NULL DEFAULT 72
                          CHECK (pr_stale_hours BETWEEN 24 AND 168),

  large_diff_multiplier   NUMERIC(5,2)    NOT NULL DEFAULT 10.0
                          CHECK (large_diff_multiplier >= 3.0 AND large_diff_multiplier <= 50.0),

  immediate_alert_types   TEXT[]          NOT NULL
                          DEFAULT ARRAY['force_push', 'pr_merged_without_review'],

  created_at              TIMESTAMPTZ     NOT NULL DEFAULT now(),
  updated_at              TIMESTAMPTZ     NOT NULL DEFAULT now()
);

COMMENT ON TABLE anomaly_rules IS
  'Per-workspace tunable anomaly-detection thresholds and immediate-alert promotion list (PRD §8.5).';

COMMENT ON COLUMN anomaly_rules.immediate_alert_types IS
  'Subset of anomalies.type values promoted to CRITICAL-style immediate routing regardless of their normally-assigned severity. Validated against the closed type set by the API (Zod), not a DB constraint.';

-- Backfill default rows for all existing workspaces. Idempotent.
-- New workspaces must insert their own row on workspace creation.
INSERT INTO anomaly_rules (workspace_id)
SELECT id FROM workspaces
ON CONFLICT (workspace_id) DO NOTHING;
