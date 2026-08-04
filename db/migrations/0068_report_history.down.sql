-- =============================================================================
-- 0068_report_history.down.sql
-- Reverses migration 0068_report_history.up.sql
-- =============================================================================

-- 4. Drop report_deliveries (must go before altering reports CHECK)
DROP TABLE IF EXISTS report_deliveries;

-- 3. Contract reports.status CHECK back to pre-0068 values
ALTER TABLE reports
  DROP CONSTRAINT IF EXISTS reports_status_check;

ALTER TABLE reports
  ADD CONSTRAINT reports_status_check
  CHECK (status IN ('pending', 'generating', 'delivered', 'failed', 'skipped'));

-- 2. Drop soft-delete columns and index
DROP INDEX IF EXISTS reports_deleted_at_idx;

ALTER TABLE reports
  DROP COLUMN IF EXISTS deleted_at,
  DROP COLUMN IF EXISTS deleted_by_user_id;

-- 1. Drop artifact_url
ALTER TABLE reports
  DROP COLUMN IF EXISTS artifact_url;
