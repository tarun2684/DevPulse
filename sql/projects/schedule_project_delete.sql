/* @name ScheduleProjectDelete */
-- Moves a project from active OR archived → pending_delete.
-- Sets delete_at = now() + 30 days (the grace period).
-- After delete_at passes, the projects.hard_delete worker performs the
-- actual hard deletion.
-- Returns NULL if the project is already pending_delete (service throws).
-- Called inside a transaction alongside audit_log.
--
-- Parameters:
--   $1  project_id    UUID
--   $2  workspace_id  UUID
UPDATE projects
SET
  status     = 'pending_delete',
  delete_at  = now() + INTERVAL '30 days',
  updated_at = now()
WHERE id           = $1::uuid
  AND workspace_id = $2::uuid
  AND status      IN ('active', 'archived')
RETURNING id, workspace_id, name, status, delete_at, updated_at;
