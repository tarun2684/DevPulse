-- Migration 0069: export_jobs table for Module 13.2 Export Options
-- Tracks on-demand export requests: report PDF, metrics CSV, developer summary CSV,
-- project summary CSV, anomaly log CSV, audit log CSV, workspace full (GDPR).
-- Artifacts stored in object storage; signed URLs generated at read time.
-- Artifacts expire after 7 days; cleanup worker sets status='expired'.

CREATE TABLE export_jobs (
  id                    UUID        NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  workspace_id          UUID        NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  requested_by_user_id  UUID        REFERENCES users(id) ON DELETE SET NULL,
  kind                  TEXT        NOT NULL CHECK (kind IN (
                                      'report_pdf',
                                      'metrics_csv',
                                      'developer_summary_csv',
                                      'project_summary_csv',
                                      'anomaly_log_csv',
                                      'audit_log_csv',
                                      'workspace_full'
                                    )),
  -- kind-specific scope: { reportId } for report_pdf;
  -- { fromDate, toDate, projectId?, membershipId? } for CSV kinds
  scope                 JSONB       NOT NULL,
  status                TEXT        NOT NULL DEFAULT 'pending' CHECK (status IN (
                                      'pending',
                                      'running',
                                      'ready',
                                      'failed',
                                      'expired'
                                    )),
  -- Object storage path: workspace/<workspace_id>/exports/<id>/<filename>
  -- Only populated when status = 'ready'
  artifact_url          TEXT,
  artifact_size_bytes   BIGINT,
  error                 TEXT,
  -- created_at + 7 days; cleanup worker marks expired + deletes artifact
  expires_at            TIMESTAMPTZ NOT NULL,
  created_at            TIMESTAMPTZ NOT NULL DEFAULT now(),
  completed_at          TIMESTAMPTZ
);

-- Primary access pattern: workspace export history, newest first
CREATE INDEX export_jobs_workspace_created_idx
  ON export_jobs (workspace_id, created_at DESC);

-- Per-requester lookup (non-admin users see only their own exports)
CREATE INDEX export_jobs_requester_idx
  ON export_jobs (requested_by_user_id, created_at DESC);

-- Cleanup worker: find expired artifacts without scanning all rows
CREATE INDEX export_jobs_cleanup_idx
  ON export_jobs (expires_at)
  WHERE status IN ('ready', 'failed');
