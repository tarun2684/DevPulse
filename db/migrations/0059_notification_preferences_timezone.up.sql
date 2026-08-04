-- Module 10.3 — Notification Preferences: timezone + batched_outbox batch_id
--
-- Two schema additions:
--
--   notification_preferences
--     + timezone TEXT nullable
--       IANA timezone name (e.g. 'America/New_York') overriding the workspace
--       timezone for this user's quiet-hours evaluation. NULL = inherit the
--       workspace timezone at service time. Stored only when the user has
--       explicitly overridden; never defaulted to 'UTC' in the DB so that
--       workspace-TZ changes propagate automatically to users who have not
--       personalised their timezone.
--
--   batched_outbox
--     + batch_id UUID nullable
--       Assigned by the notifications.batch.flush worker when it drains a
--       cohort of pending rows into one summary notification. All rows flushed
--       in the same pass share the same batch_id so the flush worker can
--       correlate rows in operational queries and the summary notification can
--       reference which items it covered. NULL = not yet flushed.
--
-- Both changes are additive (expand-only — Rules §6.4).
-- No existing rows are broken: NULL is the correct default for both columns.
--
-- Down: 0059_notification_preferences_timezone.down.sql

ALTER TABLE notification_preferences
  ADD COLUMN IF NOT EXISTS timezone TEXT;

COMMENT ON COLUMN notification_preferences.timezone IS
  'IANA timezone name for quiet-hours evaluation (e.g. "America/New_York"). NULL = use workspace timezone. User-overridable per PRD §10.3.';

CREATE INDEX IF NOT EXISTS notification_preferences_user_timezone_idx
  ON notification_preferences (user_id)
  WHERE timezone IS NOT NULL;

ALTER TABLE batched_outbox
  ADD COLUMN IF NOT EXISTS batch_id UUID;

COMMENT ON COLUMN batched_outbox.batch_id IS
  'Assigned by notifications.batch.flush when this row is flushed into a summary notification. All rows flushed in the same pass share a batch_id. NULL = pending flush.';

CREATE INDEX IF NOT EXISTS batched_outbox_batch_id_idx
  ON batched_outbox (batch_id)
  WHERE batch_id IS NOT NULL;
