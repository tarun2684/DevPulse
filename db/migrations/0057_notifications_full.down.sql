-- Down: 0057_notifications_full
-- Reverses all changes from 0057_notifications_full.up.sql.
-- Restores notification_preferences and notifications to their 0047 shape.
-- Drops push_tokens and batched_outbox entirely.

-- ── Drop new tables ───────────────────────────────────────────────────────────

DROP TABLE IF EXISTS batched_outbox;
DROP TABLE IF EXISTS push_tokens;

-- ── Revert notifications columns ──────────────────────────────────────────────

DROP INDEX IF EXISTS notifications_created_at_idx;

ALTER TABLE notifications
  DROP COLUMN IF EXISTS expires_at;

ALTER TABLE notifications
  DROP COLUMN IF EXISTS source_insight_id;

ALTER TABLE notifications
  DROP COLUMN IF EXISTS source_report_id;

-- ── Revert notification_preferences columns ───────────────────────────────────

ALTER TABLE notification_preferences
  DROP CONSTRAINT IF EXISTS notification_preferences_frequency_check;

ALTER TABLE notification_preferences
  DROP COLUMN IF EXISTS frequency;

ALTER TABLE notification_preferences
  DROP COLUMN IF EXISTS push_enabled;
