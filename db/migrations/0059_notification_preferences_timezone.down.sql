-- Rollback: 0059_notification_preferences_timezone
--
-- Removes the two additive columns added in the up migration.
-- Safe to run even if no rows were written with the new columns
-- (both columns are nullable).

DROP INDEX IF EXISTS batched_outbox_batch_id_idx;
ALTER TABLE batched_outbox
  DROP COLUMN IF EXISTS batch_id;

DROP INDEX IF EXISTS notification_preferences_user_timezone_idx;
ALTER TABLE notification_preferences
  DROP COLUMN IF EXISTS timezone;
