-- Module 8.5 — Anomaly Notification (PRD §8.5, Plan Phase 9)
--
-- anomalies
--   One row per rule-based detection event from Module 8.1-8.4 (inactivity,
--   unusual activity, PR anomalies, project anomalies). Distinct from the
--   `insights` table (migration 0025) — `insights` holds AI-generated
--   narrative content (recognition/flag/suggestion/anomaly types written by
--   an LLM); `anomalies` holds deterministic, rule-based detections that
--   feed the §8.5 routing engine (immediate notification / daily report
--   risk_flags / log-only) based on `severity`.
--
--   subject_type/subject_id is polymorphic, matching the established pattern
--   in insights (migration 0025) — no FK; subject_type determines which
--   table the UUID references. subject_id = membership_id for 'developer',
--   project_id for 'project', workspace_id (duplicated) for 'workspace'.
--
--   detail JSONB carries the type-specific evidence (e.g. diff size and
--   30-day average for large_diff) — always populated, links the anomaly
--   back to the data that triggered it, mirroring insights.source_data_ref.
--
--   acknowledged / acknowledged_by_user_id / acknowledged_at support
--   acknowledgment-based deduplication (PRD §8.5) — acknowledged anomalies
--   are excluded from subsequent daily report risk_flags composition.
--
-- Down: 0045_anomalies.down.sql

CREATE TABLE anomalies (
  id                      UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id            UUID        NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,

  type                    TEXT        NOT NULL
                          CHECK (type IN (
                            'inactivity',
                            'force_push',
                            'large_diff',
                            'outside_hours',
                            'file_deletion_spike',
                            'revert_commit',
                            'pr_stale',
                            'pr_complex',
                            'pr_merged_without_review',
                            'pr_closed_no_merge',
                            'pr_merge_conflict_detected',
                            'project_inactivity',
                            'project_concentration_risk',
                            'project_contributor_drop'
                          )),

  severity                TEXT        NOT NULL
                          CHECK (severity IN ('info', 'warning', 'critical')),

  subject_type            TEXT        NOT NULL
                          CHECK (subject_type IN ('developer', 'project', 'workspace')),
  -- membership_id for 'developer', project_id for 'project', workspace_id
  -- (duplicated) for 'workspace'. No FK — see header comment.
  subject_id              UUID        NOT NULL,

  -- Type-specific evidence that triggered this anomaly (e.g. diff line count
  -- + 30-day average for large_diff, PR id + hours open for pr_stale).
  -- Always populated — never an empty object.
  detail                  JSONB       NOT NULL DEFAULT '{}',

  acknowledged            BOOLEAN     NOT NULL DEFAULT FALSE,
  acknowledged_by_user_id UUID        REFERENCES users(id) ON DELETE SET NULL,
  acknowledged_at         TIMESTAMPTZ,

  -- When the underlying condition was detected (may differ from created_at
  -- for backfilled/batch detection runs).
  detected_at             TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_at              TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Supports: "anomaly log filterable by type/severity/project/date"
-- (PRD §8.5), and the daily report risk_flags warning-tier pull
-- (severity + acknowledged + detected_at range).
CREATE INDEX anomalies_workspace_detected_idx
  ON anomalies (workspace_id, detected_at DESC);

CREATE INDEX anomalies_workspace_severity_ack_idx
  ON anomalies (workspace_id, severity, acknowledged, detected_at DESC);

-- Supports: "all anomalies about one subject" (Transparency Mode §9.3,
-- per-developer/per-project anomaly panels).
CREATE INDEX anomalies_subject_idx
  ON anomalies (workspace_id, subject_type, subject_id, detected_at DESC);

-- Supports: GET /anomalies?type= filter.
CREATE INDEX anomalies_workspace_type_idx
  ON anomalies (workspace_id, type, detected_at DESC);

COMMENT ON TABLE anomalies IS
  'Rule-based detection events from Module 8.1-8.4, routed by severity per Module 8.5 (PRD §8.5).';

COMMENT ON COLUMN anomalies.subject_id IS
  'Polymorphic — membership_id (developer), project_id (project), or workspace_id (workspace). No FK by design (see migration header comment).';

COMMENT ON COLUMN anomalies.detail IS
  'Type-specific evidence (diff sizes, PR ids, thresholds) that triggered this anomaly. Always populated.';
