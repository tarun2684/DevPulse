-- Down: 0058_notifications_channels
-- Reverses all changes from 0058_notifications_channels.up.sql.

-- ── Drop notification_deliveries ──────────────────────────────────────────────

DROP TABLE IF EXISTS notification_deliveries;

-- ── Revert users ──────────────────────────────────────────────────────────────

ALTER TABLE users
  DROP COLUMN IF EXISTS email_deliverable;

-- ── Revert push_tokens ────────────────────────────────────────────────────────

DROP INDEX IF EXISTS push_tokens_user_active_idx;

CREATE INDEX push_tokens_user_idx
  ON push_tokens (user_id);

ALTER TABLE push_tokens
  DROP COLUMN IF EXISTS revoked_at;

-- ── Revert notifications.channel CHECK ───────────────────────────────────────

ALTER TABLE notifications
  DROP CONSTRAINT IF EXISTS notifications_channel_check;

ALTER TABLE notifications
  ADD CONSTRAINT notifications_channel_check
    CHECK (channel IN ('email', 'in_app'));

-- ── Revert notifications.read_at ─────────────────────────────────────────────

ALTER TABLE notifications
  DROP COLUMN IF EXISTS read_at;
