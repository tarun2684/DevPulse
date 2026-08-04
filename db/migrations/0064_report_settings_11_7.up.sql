-- Migration 0064: Module 11.7 Report Settings
-- Creates: report_settings, project_report_subscriptions, scheduled_exports

-- ── report_settings ──────────────────────────────────────────────────────────
-- Per-workspace configuration of which sections appear in daily and weekly
-- reports. Row is created on first PATCH; GET falls back to defaults if absent.

CREATE TABLE IF NOT EXISTS report_settings (
  workspace_id    UUID        NOT NULL PRIMARY KEY
                              REFERENCES workspaces(id) ON DELETE CASCADE,
  daily_sections  JSONB       NOT NULL
                              DEFAULT '{"header":true,"per_member":true,"aggregate":true,"project_summary":true,"highlight":true,"risk_flags":true}',
  weekly_sections JSONB       NOT NULL
                              DEFAULT '{"team_velocity_trend":true,"top_contributor":true,"most_improved":true,"project_momentum":true,"pr_health":true,"team_heartbeat":true}',
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ── project_report_subscriptions ─────────────────────────────────────────────
-- Opt-in per-project report subscriptions for individual users.
-- When ANY subscription exists for (project_id, report_type), only those
-- users receive the project section; otherwise delivery falls back to all
-- admins + managers in the workspace.

CREATE TABLE IF NOT EXISTS project_report_subscriptions (
  id            UUID        NOT NULL PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id  UUID        NOT NULL REFERENCES workspaces(id)  ON DELETE CASCADE,
  project_id    UUID        NOT NULL REFERENCES projects(id)    ON DELETE CASCADE,
  user_id       UUID        NOT NULL REFERENCES users(id)       ON DELETE CASCADE,
  report_type   TEXT        NOT NULL
                            CONSTRAINT prs_report_type_ck
                            CHECK (report_type IN ('daily', 'weekly', 'both')),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),

  CONSTRAINT prs_unique_sub UNIQUE (project_id, user_id, report_type)
);

CREATE INDEX IF NOT EXISTS prs_workspace_idx
  ON project_report_subscriptions (workspace_id);

CREATE INDEX IF NOT EXISTS prs_project_idx
  ON project_report_subscriptions (project_id);

CREATE INDEX IF NOT EXISTS prs_user_idx
  ON project_report_subscriptions (user_id);

-- ── scheduled_exports ────────────────────────────────────────────────────────
-- Configured recurring CSV exports (PRD §13.3 / backend plan §18.2).
-- Create/update/delete lives in Module 13; this table is created here so
-- Module 11.7 can expose a read-only GET for the settings surface.

CREATE TABLE IF NOT EXISTS scheduled_exports (
  id              UUID        NOT NULL PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id    UUID        NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  recipient_email TEXT        NOT NULL,
  frequency       TEXT        NOT NULL
                              CONSTRAINT se_frequency_ck
                              CHECK (frequency IN ('weekly', 'monthly')),
  scope           JSONB       NOT NULL
                              DEFAULT '{"includes":["developer_summary","project_summary","anomaly_log"]}',
  active          BOOLEAN     NOT NULL DEFAULT TRUE,
  next_run_at     TIMESTAMPTZ NOT NULL,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS se_workspace_idx
  ON scheduled_exports (workspace_id);

CREATE INDEX IF NOT EXISTS se_next_run_idx
  ON scheduled_exports (next_run_at)
  WHERE active = TRUE;
