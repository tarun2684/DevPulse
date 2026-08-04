/* @name DeleteProjectMember */
-- Removes a member from a project.
-- workspace_id scope guard is applied via the memberships join.
-- Returns the deleted row so the service can confirm it existed.
-- Called inside a transaction alongside audit_log.
--
-- Parameters:
--   $1  project_id    UUID
--   $2  membership_id UUID
--   $3  workspace_id  UUID  (scope guard: ensures membership belongs to workspace)
DELETE FROM project_members pm
USING memberships m
WHERE pm.project_id    = $1::uuid
  AND pm.membership_id = $2::uuid
  AND m.id             = pm.membership_id
  AND m.workspace_id   = $3::uuid
RETURNING pm.project_id, pm.membership_id, pm.added_by, pm.added_at;
