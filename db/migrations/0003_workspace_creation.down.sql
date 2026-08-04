-- =============================================================================
-- 0003_workspace_creation.down.sql
-- Reverses 0003_workspace_creation.up.sql.
-- Drops the columns added by that migration in reverse order.
-- =============================================================================

DROP INDEX IF EXISTS workspaces_deleted_at_idx;

ALTER TABLE workspaces
  DROP COLUMN IF EXISTS deleted_at,
  DROP COLUMN IF EXISTS weekend_skip,
  DROP COLUMN IF EXISTS report_channels,
  DROP COLUMN IF EXISTS weekly_digest_day,
  DROP COLUMN IF EXISTS daily_report_time,
  DROP COLUMN IF EXISTS working_days,
  DROP COLUMN IF EXISTS logo_storage_key;
