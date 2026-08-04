-- Rollback migration 0071: remove expanded columns from scheduled_exports.
-- Restores the table to its 0064 shape.

ALTER TABLE scheduled_exports
  DROP COLUMN IF EXISTS created_by_user_id,
  DROP COLUMN IF EXISTS kind,
  DROP COLUMN IF EXISTS last_run_at,
  DROP COLUMN IF EXISTS last_run_status,
  DROP COLUMN IF EXISTS updated_at;

-- Restore the original scope default
ALTER TABLE scheduled_exports
  ALTER COLUMN scope SET DEFAULT '{"includes":["developer_summary","project_summary","anomaly_log"]}';

-- Restore original index name
DROP INDEX IF EXISTS se_active_next_run_idx;

CREATE INDEX IF NOT EXISTS se_next_run_idx
  ON scheduled_exports (next_run_at)
  WHERE active = TRUE;
