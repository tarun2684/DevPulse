-- =============================================================================
-- 0060_audit_log_read.up.sql
-- Module 11.8 — Audit Log read path additions.
--
-- Changes:
--   1. Add `target_ref` GENERATED ALWAYS stored column to audit_log.
--      Computed as: target_type || ':' || target_id when both are present,
--      otherwise falls back to target_id alone.  This matches the single-field
--      filter parameter `targetRef` on the list endpoint without requiring the
--      caller to know about the target_type/target_id split.
--
--   2. Add composite index supporting LIKE-prefix scans on action_type
--      (e.g. actionType=consent.%) — requires text_pattern_ops.
--
--   3. Add index on (workspace_id, target_ref) for exact targetRef filter.
--
-- Rules satisfied:
--   §5.5.1 — indexes shipped in the same migration as the queries that need them.
--   §5.5.2 — large existing table; CONCURRENTLY is used for the new indexes
--             so production traffic is not blocked.  CONCURRENTLY cannot run
--             inside an explicit transaction block — indexes are created
--             outside of BEGIN/COMMIT here.  The column ADD is still instant
--             because GENERATED ALWAYS STORED is evaluated at write time, not
--             scan time.
--   §6.4   — expand-only: new column, new indexes. No existing column altered.
-- =============================================================================

-- Step 1: add computed column.
-- GENERATED ALWAYS AS ... STORED means the value is written at INSERT/UPDATE
-- time — exactly like a normal column from a query perspective.
-- The expression mirrors the pattern already used by AuditRepository.insert():
--   target_type || ':' || target_id  (e.g. 'membership:550e8400-...')
-- When only target_id is present (target_type IS NULL), we store target_id raw
-- so that legacy rows written before this migration are still filterable.
ALTER TABLE audit_log
  ADD COLUMN IF NOT EXISTS target_ref TEXT GENERATED ALWAYS AS (
    CASE
      WHEN target_type IS NOT NULL AND target_id IS NOT NULL
        THEN target_type || ':' || target_id
      ELSE target_id
    END
  ) STORED;

-- Step 2: index supporting LIKE-prefix on action_type within a workspace.
-- text_pattern_ops enables the index to be used for LIKE 'prefix%' queries
-- in the C locale.  The workspace_id leading column makes every admin query
-- a range scan on one workspace rather than a full-table scan.
-- CONCURRENTLY avoids an exclusive lock on audit_log (which can be large).
CREATE INDEX CONCURRENTLY IF NOT EXISTS audit_log_action_type_prefix_idx
  ON audit_log (workspace_id, action_type text_pattern_ops, created_at DESC);

-- Step 3: index for exact targetRef match within a workspace.
CREATE INDEX CONCURRENTLY IF NOT EXISTS audit_log_target_ref_idx
  ON audit_log (workspace_id, target_ref);
