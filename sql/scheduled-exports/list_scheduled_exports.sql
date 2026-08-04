-- list_scheduled_exports.sql
-- Returns all scheduled exports for a workspace (active and inactive), newest first.
-- Used by both Module 11.7 (read-only settings view) and Module 13.3 (admin CRUD).
-- $1  workspace_id  uuid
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
WHERE workspace_id = $1::uuid
ORDER BY created_at DESC;
