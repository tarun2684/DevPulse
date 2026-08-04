-- =============================================================================
-- 0060_audit_log_read.down.sql
-- Reverses the expand step from 0060_audit_log_read.up.sql.
-- =============================================================================

DROP INDEX IF EXISTS audit_log_target_ref_idx;
DROP INDEX IF EXISTS audit_log_action_type_prefix_idx;

ALTER TABLE audit_log
  DROP COLUMN IF EXISTS target_ref;
