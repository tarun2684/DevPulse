-- soft_delete_report.sql
-- Module 13.1 — Report History: admin-only soft-delete.
--
-- Sets status = 'deleted', records deleted_at and the acting admin's user ID.
-- Idempotent guard: WHERE status != 'deleted' — replaying on an already-deleted
-- report returns zero rows (caller maps to REPORT_NOT_FOUND / 404).
-- artifact_url is intentionally retained (audit trail preserved per PRD §13.1).
--
-- Parameters:
--   $1  report_id        UUID   NOT NULL
--   $2  workspace_id     UUID   NOT NULL
--   $3  actor_user_id    UUID   NOT NULL

UPDATE reports
SET
  status             = 'deleted',
  deleted_at         = now(),
  deleted_by_user_id = $3::uuid,
  updated_at         = now()
WHERE id           = $1::uuid
  AND workspace_id = $2::uuid
  AND status      != 'deleted'
RETURNING
  id,
  workspace_id,
  type,
  period_date::text,
  status,
  deleted_at,
  deleted_by_user_id
