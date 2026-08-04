-- delete_audit_log_hard_deleted_workspaces.sql
-- Retention worker: delete audit_log rows belonging to workspaces that were
-- hard-deleted more than 12 months ago.
--
-- Rules §11.8 (PRD) + Backend Rules §13.8:
--   Audit log has a MINIMUM 12-month retention regardless of workspace
--   retention_months setting.  Normal data-retention jobs MUST NOT touch
--   audit_log.  Only this query (called by the audit.retention worker) may
--   delete audit_log rows, and only for workspaces that have been fully
--   hard-deleted for at least 12 months.
--
-- Parameters:
--   $1  batch_size  INT  — max rows to delete per call (worker loops until 0)
--
-- Returns: number of rows deleted (use pg_result.rowCount in Node).
--
-- The query joins to workspaces to find which workspace_ids meet the
-- 12-month hard-deleted condition.  It uses a CTE for clarity and to
-- confine the workspace lookup to a single scan.

WITH eligible_workspaces AS (
  SELECT id
  FROM workspaces
  WHERE deleted_at IS NOT NULL
    AND deleted_at < now() - INTERVAL '12 months'
),

target_rows AS (
  SELECT al.id
  FROM audit_log al
  JOIN eligible_workspaces ew ON ew.id = al.workspace_id
  LIMIT $1::int
)

DELETE FROM audit_log
WHERE id IN (SELECT id FROM target_rows);
