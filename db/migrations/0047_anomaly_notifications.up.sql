-- Module 8.5 — Anomaly Notification: minimal notification delivery slice.
--
-- This migration intentionally implements ONLY what Module 8.5's routing
-- engine needs (per-user channel preference + quiet hours + a delivery
-- record), not the full Module 10 (Notifications and Alerts) surface —
-- batching/frequency, push tokens, and the 8-notification-type catalogue
-- are deferred to the dedicated Module 10 implementation. The schema below
-- is forward-compatible: Module 10 can ALTER/extend these tables rather
-- than replace them.
--
-- notification_preferences
--   Per-(user, notification_type) channel + quiet-hours configuration.
--   notification_type is free TEXT (not a CHECK enum) because Module 10's
--   eventual catalogue (8 types per PRD §10.1) is out of scope here — only
--   'anomaly_critical' rows are written/read by this migration's consumer.
--   Absence of a row means "use defaults": email+in_app enabled, no quiet
--   hours configured (see AnomalyNotificationRouter default-preference
--   fallback).
--
--   quiet_hours_start/quiet_hours_end are TIME (workspace-timezone wall-clock,
--   not TIMESTAMPTZ) — PRD §10.3 "no notifications delivered outside
--   configured working hours". NULL in either column means quiet hours are
--   not configured for this user/type.
--
-- notifications
--   One row per (user, channel) delivery — a single anomaly fan-out to N
--   recipients across 2 channels produces up to 2*N rows. source_anomaly_id
--   links back to the triggering anomalies row (migration 0045) for
--   traceability; ON DELETE SET NULL so deleting an anomaly (not currently
--   supported by any code path) cannot orphan-delete notification history.
--
-- Rules §4.10.3 — pseudonymisation mode must be honoured by every output
-- surface including notifications; payload JSONB is built by the service
-- layer AFTER consent/pseudonymisation projection, never raw subject data.
--
-- Down: 0047_anomaly_notifications.down.sql

CREATE TABLE notification_preferences (
  user_id             UUID        NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  notification_type   TEXT        NOT NULL,

  email_enabled       BOOLEAN     NOT NULL DEFAULT TRUE,
  in_app_enabled      BOOLEAN     NOT NULL DEFAULT TRUE,

  -- Workspace-local wall-clock time, NULL = quiet hours not configured.
  quiet_hours_start   TIME,
  quiet_hours_end     TIME,

  created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT now(),

  PRIMARY KEY (user_id, notification_type)
);

COMMENT ON TABLE notification_preferences IS
  'Per-user, per-notification-type channel and quiet-hours configuration (PRD §10.3). Minimal slice for Module 8.5 — only anomaly_critical is populated/consumed today.';

CREATE TABLE notifications (
  id                  UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id        UUID        NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  user_id             UUID        NOT NULL REFERENCES users(id) ON DELETE CASCADE,

  type                TEXT        NOT NULL,
  channel             TEXT        NOT NULL CHECK (channel IN ('email', 'in_app')),

  -- Post-consent-projection payload (e.g. { "anomaly_type": "force_push",
  -- "subject_label": "Priya Shah" | "a team member", "severity": "critical" }).
  -- Never raw subject data prior to consent/pseudonymisation projection.
  payload             JSONB       NOT NULL DEFAULT '{}',

  source_anomaly_id   UUID        REFERENCES anomalies(id) ON DELETE SET NULL,

  read                BOOLEAN     NOT NULL DEFAULT FALSE,
  delivered_at        TIMESTAMPTZ,

  created_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Supports: in-app notification centre "unread first, newest first" (PRD §10.2).
CREATE INDEX notifications_user_unread_idx
  ON notifications (user_id, read, created_at DESC);

-- Supports: "which notifications were fanned out for this anomaly" (audit/debug).
CREATE INDEX notifications_source_anomaly_idx
  ON notifications (source_anomaly_id)
  WHERE source_anomaly_id IS NOT NULL;

COMMENT ON TABLE notifications IS
  'One row per (user, channel) delivery. Minimal slice for Module 8.5 immediate critical-anomaly fan-out; full Module 10 catalogue is a separate, additive implementation.';
