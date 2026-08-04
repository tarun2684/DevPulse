-- select_scheduled_export_by_id.sql
-- Fetches a single scheduled export, scoped to workspace for RBAC safety.
-- $1  id            uuid
-- $2  workspace_id  uuid
SELECT
  id,
  workspace_id,
  created_by_user_id,
  kind,
  recipient_email,
  frequency,
  scope,
  active,
  next_run_at,
  last_run_at,
  last_run_status,
  created_at,
  updated_at
FROM scheduled_exports
WHERE id           = $1::uuid
  AND workspace_id = $2::uuid;
