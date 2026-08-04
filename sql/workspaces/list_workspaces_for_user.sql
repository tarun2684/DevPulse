/* @name ListWorkspacesForUser */
-- Returns all active workspaces where the given user has an active membership.
-- Ordered oldest-first (creation order) so the UI can display workspaces
-- consistently without client-side sorting.
--
-- Excludes soft-deleted workspaces and removed memberships.
--
-- Parameters:
--   $1  user_id  UUID
SELECT
  w.id,
  w.slug,
  w.name,
  w.timezone,
  w.industry_tag,
  w.logo_url,
  w.retention_months,
  w.pseudonymise,
  w.created_at,
  w.updated_at,
  m.id   AS membership_id,
  m.role AS my_role
FROM workspaces w
INNER JOIN memberships m
  ON  m.workspace_id = w.id
  AND m.user_id      = $1::uuid
  AND m.status       = 'active'
WHERE w.deleted_at IS NULL
ORDER BY w.created_at ASC;
