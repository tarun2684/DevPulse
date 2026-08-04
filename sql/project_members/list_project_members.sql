/* @name ListProjectMembers */
-- Returns all members assigned to a project with user display info.
-- Scoped by workspace_id via the memberships join.
-- Ordered by when they were added.
-- Pseudonymisation (workspace.pseudonymise flag) is applied by the service
-- layer — this query always returns full_name and email; the service nulls
-- them out when the flag is set.
--
-- Parameters:
--   $1  project_id    UUID
--   $2  workspace_id  UUID  (scope guard)
SELECT
  pm.project_id,
  pm.membership_id,
  pm.added_by,
  pm.added_at,
  m.user_id,
  m.role,
  m.status           AS membership_status,
  u.email,
  u.full_name
FROM project_members pm
INNER JOIN memberships m ON m.id = pm.membership_id
INNER JOIN users       u ON u.id = m.user_id
WHERE pm.project_id  = $1::uuid
  AND m.workspace_id = $2::uuid
ORDER BY pm.added_at ASC;
