-- Module 10.2 — Channels: schema additions for full delivery tracking.
--
-- Extends the Module 10.1 schema (migration 0057) with the columns and tables
-- needed for per-channel delivery lifecycle tracking, push token revocation,
-- in-app read timestamps, and email deliverability gating.
--
-- All changes are expand-only (add columns / new table) — no column removals.
-- The channel CHECK constraint on notifications is replaced to include 'push'.
--
-- Changes to existing tables:
--
--   notifications
--     + read_at TIMESTAMPTZ nullable — set when user reads a notification;
--       read BOOLEAN remains for backward compat and index reuse.
--
--   notifications.channel CHECK — expanded from ('email','in_app') to
--     include 'push' so mobile push delivery rows can be recorded.
--
--   push_tokens
--     + revoked_at TIMESTAMPTZ nullable — set when FCM returns token-invalid
--       (UNREGISTERED / INVALID_ARGUMENT). Active-token queries filter WHERE
--       revoked_at IS NULL.
--
--   users
--     + email_deliverable BOOLEAN NOT NULL DEFAULT TRUE — set to FALSE on
--       hard bounce. Email delivery worker skips users with this = FALSE.
--
-- New tables:
--
--   notification_deliveries
--     Per-channel delivery attempt lifecycle. One row per (notification, channel)
--     attempt. status progresses: pending → sent → delivered (happy path) or
--     pending → failed (retried by BullMQ) or pending → bounced (terminal, no retry).
--
-- Rules §5.7 — no source code content stored.
-- Rules §12.7 — transient failures retry via BullMQ; hard bounces are terminal here.
-- Rules §4.3  — payload in notifications.payload is always post-consent-projection.
--
-- Down: 0058_notifications_channels.down.sql

-- ── notifications: add read_at ────────────────────────────────────────────────

ALTER TABLE notifications
  ADD COLUMN IF NOT EXISTS read_at TIMESTAMPTZ;

COMMENT ON COLUMN notifications.read_at IS
  'Timestamp when the user read this notification. NULL = unread. Set alongside read=TRUE.';

-- ── notifications: expand channel CHECK to include push ───────────────────────

-- Drop the old constraint first (expand operation).
ALTER TABLE notifications
  DROP CONSTRAINT IF EXISTS notifications_channel_check;

ALTER TABLE notifications
  ADD CONSTRAINT notifications_channel_check
    CHECK (channel IN ('email', 'in_app', 'push'));

-- ── push_tokens: add revoked_at ───────────────────────────────────────────────

ALTER TABLE push_tokens
  ADD COLUMN IF NOT EXISTS revoked_at TIMESTAMPTZ;

COMMENT ON COLUMN push_tokens.revoked_at IS
  'Set by deliver.push worker when FCM returns UNREGISTERED or INVALID_ARGUMENT. Active-token queries filter WHERE revoked_at IS NULL.';

-- Replace the broad user index with a partial index covering only active tokens.
DROP INDEX IF EXISTS push_tokens_user_idx;

CREATE INDEX push_tokens_user_active_idx
  ON push_tokens (user_id)
  WHERE revoked_at IS NULL;

-- ── users: add email_deliverable ──────────────────────────────────────────────

ALTER TABLE users
  ADD COLUMN IF NOT EXISTS email_deliverable BOOLEAN NOT NULL DEFAULT TRUE;

COMMENT ON COLUMN users.email_deliverable IS
  'FALSE after a hard bounce from the email provider. deliver.email worker skips this user until re-enabled by support.';

-- ── notification_deliveries ───────────────────────────────────────────────────

CREATE TABLE notification_deliveries (
  id              UUID        PRIMARY KEY DEFAULT gen_random_uuid(),

  -- Links to the notification row. CASCADE DELETE: if the notification is purged
  -- by the retention worker, delivery records are removed with it.
  notification_id UUID        NOT NULL REFERENCES notifications(id) ON DELETE CASCADE,

  -- Channel for this attempt ('email', 'in_app', 'push').
  channel         TEXT        NOT NULL
                  CHECK (channel IN ('email', 'in_app', 'push')),

  -- Lifecycle state:
  --   pending   — row inserted, worker processing.
  --   sent      — provider accepted the message (email ACK, push FCM ACK).
  --   delivered — confirmed delivery (in_app = row written; email = webhook; push = FCM).
  --   failed    — transient error; BullMQ will retry up to 3 times.
  --   bounced   — hard bounce; no retry, email_deliverable set to FALSE.
  status          TEXT        NOT NULL DEFAULT 'pending'
                  CHECK (status IN ('pending', 'sent', 'delivered', 'failed', 'bounced')),

  attempted_at    TIMESTAMPTZ NOT NULL DEFAULT now(),

  -- Set when status transitions to 'delivered'.
  delivered_at    TIMESTAMPTZ,

  -- Provider error message or FCM error code for debugging. NULL on success.
  error           TEXT
);

-- Delivery status lookup for a given notification (GET .../deliveries admin endpoint).
CREATE INDEX notification_deliveries_notification_idx
  ON notification_deliveries (notification_id, channel);

-- Retry sweep: find failed rows that are recent enough to retry.
CREATE INDEX notification_deliveries_status_idx
  ON notification_deliveries (status, attempted_at)
  WHERE status IN ('pending', 'failed');

COMMENT ON TABLE notification_deliveries IS
  'Per-channel delivery attempt tracking for Module 10.2. One row per (notification, channel) attempt. Retained as long as the parent notification exists (CASCADE DELETE, PRD §10.4 90-day retention).';
