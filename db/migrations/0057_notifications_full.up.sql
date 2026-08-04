-- Module 10.1 — Notifications and Alerts: full implementation.
--
-- This migration EXTENDS the minimal Module 8.5 stub (migration 0047) via
-- ALTER TABLE rather than recreating tables, preserving all existing rows.
--
-- Changes to existing tables:
--
--   notification_preferences
--     + push_enabled  BOOLEAN NOT NULL DEFAULT FALSE
--       Mobile push channel opt-in (PRD §10.2 — "push" is a first-class channel).
--     + frequency     TEXT NOT NULL DEFAULT 'immediate'
--       'immediate' = deliver as events arrive; 'batched' = collect into one daily
--       digest per PRD §10.3 "frequency control: immediate vs batched daily digest".
--
--   notifications
--     + source_report_id  UUID REFERENCES reports(id) ON DELETE SET NULL
--       Links daily_report_ready / weekly_digest_ready notifications back to the
--       report row (Module 5.1 / 6.1) for history tracing.
--     + source_insight_id UUID (no FK — polymorphic, matches insights.id pattern)
--       Links new_ai_insight notifications back to the insights row (Module 4.3).
--     + expires_at    TIMESTAMPTZ
--       Future: mid-week nudge notifications expire when no longer relevant.
--
-- New tables:
--
--   push_tokens
--     One row per registered mobile device token (FCM Android / APNS iOS / FCM iOS).
--     UNIQUE(user_id, token) — duplicate registration is a no-op via upsert.
--     Tokens are ephemeral; ON DELETE CASCADE when the user is removed.
--
--   batched_outbox
--     Staging area for notifications whose frequency='batched'. The
--     notifications.batch.flush BullMQ job drains this table daily at the
--     workspace's digest time and at end-of-quiet-hours, composing one summary
--     notification per user. flushed_at=NULL means pending.
--
-- Rules §5.7 — no source code content stored.
-- Rules §4.3 — payload is always built post-consent-projection; never raw subject data.
-- Rules §11.6.1 — no PII in operational logs; payload JSONB carries only
--   post-projection fields (subject_label = 'Priya Shah' | 'a team member').
--
-- Down: 0057_notifications_full.down.sql

-- ── Extend notification_preferences ──────────────────────────────────────────

ALTER TABLE notification_preferences
  ADD COLUMN IF NOT EXISTS push_enabled BOOLEAN NOT NULL DEFAULT FALSE;

ALTER TABLE notification_preferences
  ADD COLUMN IF NOT EXISTS frequency TEXT NOT NULL DEFAULT 'immediate';

ALTER TABLE notification_preferences
  ADD CONSTRAINT notification_preferences_frequency_check
    CHECK (frequency IN ('immediate', 'batched'));

COMMENT ON COLUMN notification_preferences.push_enabled IS
  'Mobile push channel enabled for this (user, type) pair (PRD §10.2).';

COMMENT ON COLUMN notification_preferences.frequency IS
  'immediate = deliver on event; batched = collect into daily digest (PRD §10.3).';

-- ── Extend notifications ──────────────────────────────────────────────────────

ALTER TABLE notifications
  ADD COLUMN IF NOT EXISTS source_report_id UUID REFERENCES reports(id) ON DELETE SET NULL;

ALTER TABLE notifications
  ADD COLUMN IF NOT EXISTS source_insight_id UUID;

ALTER TABLE notifications
  ADD COLUMN IF NOT EXISTS expires_at TIMESTAMPTZ;

COMMENT ON COLUMN notifications.source_report_id IS
  'Set for daily_report_ready and weekly_digest_ready types — links to the triggering report row.';

COMMENT ON COLUMN notifications.source_insight_id IS
  'Set for new_ai_insight type — polymorphic reference to insights(id). No FK by design (matches pattern of insights.source_data_ref).';

COMMENT ON COLUMN notifications.expires_at IS
  'Optional expiry for time-bounded notifications (e.g. mid-week nudges). NULL = never expires.';

-- Index for the retention worker — efficiently find old rows to delete (PRD §10.4 — 90 days).
CREATE INDEX IF NOT EXISTS notifications_created_at_idx
  ON notifications (created_at);

-- ── push_tokens ───────────────────────────────────────────────────────────────

CREATE TABLE push_tokens (
  id            UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id       UUID        NOT NULL REFERENCES users(id) ON DELETE CASCADE,

  -- FCM (Android), APNS (iOS native), or FCM (iOS via Firebase).
  platform      TEXT        NOT NULL
                CHECK (platform IN ('fcm_android', 'apns_ios', 'fcm_ios')),

  -- Device push token from the OS/FCM registration. Tokens rotate; the device
  -- re-registers on each app launch, which upserts this row.
  token         TEXT        NOT NULL,

  -- Human label set by the mobile app for device management UI (e.g. "iPhone 15").
  device_label  TEXT,

  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),

  -- Updated on each successful push delivery so stale tokens can be identified.
  last_used_at  TIMESTAMPTZ,

  -- Duplicate token registration (same user + same token) is a no-op via
  -- INSERT ... ON CONFLICT (user_id, token) DO UPDATE SET last_used_at = now().
  UNIQUE (user_id, token)
);

CREATE INDEX push_tokens_user_idx
  ON push_tokens (user_id);

COMMENT ON TABLE push_tokens IS
  'Mobile device push tokens (FCM/APNS). One row per registered device. Upserted on each app launch (PRD §10.2 — push channel).';

-- ── batched_outbox ────────────────────────────────────────────────────────────

CREATE TABLE batched_outbox (
  id                UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id           UUID        NOT NULL REFERENCES users(id)       ON DELETE CASCADE,
  workspace_id      UUID        NOT NULL REFERENCES workspaces(id)  ON DELETE CASCADE,

  -- Mirrors notification_preferences.notification_type — validated at service layer
  -- against the NotificationType registry (src/modules/notifications/types.ts).
  notification_type TEXT        NOT NULL,

  -- Post-consent-projection payload. Same invariant as notifications.payload:
  -- never raw subject data prior to consent/pseudonymisation projection.
  payload           JSONB       NOT NULL DEFAULT '{}',

  enqueued_at       TIMESTAMPTZ NOT NULL DEFAULT now(),

  -- NULL = pending flush; set by notifications.batch.flush worker.
  flushed_at        TIMESTAMPTZ
);

-- Primary access pattern: flush worker pulls all unflushed rows for a user.
CREATE INDEX batched_outbox_user_unflushed_idx
  ON batched_outbox (user_id, flushed_at)
  WHERE flushed_at IS NULL;

-- Secondary: workspace-scoped cleanup if a workspace is deleted mid-batch.
CREATE INDEX batched_outbox_workspace_idx
  ON batched_outbox (workspace_id, enqueued_at);

COMMENT ON TABLE batched_outbox IS
  'Staging area for notifications with frequency=''batched''. Drained by notifications.batch.flush worker into one summary notification per user (PRD §10.3).';
