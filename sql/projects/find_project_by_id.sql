/* @name FindProjectById */
-- Fetches a project with live member_count and repo_count.
-- Returns rows in all states including pending_delete (service decides).
-- Scoped by workspace_id to prevent cross-workspace access.
--
-- Parameters:
--   $1  project_id    UUID
--   $2  workspace_id  UUID
SELECT
  p.id,
  p.workspace_id,
  p.name,
  p.description,
  p.status,
  p.delete_at,
  p.archived_at,
  p.created_at,
  p.updated_at,
  (SELECT COUNT(*)::integer FROM project_members pm WHERE pm.project_id = p.id) AS member_count,
  (SELECT COUNT(*)::integer FROM project_repos   pr WHERE pr.project_id = p.id) AS repo_count
FROM projects p
WHERE p.id           = $1::uuid
  AND p.workspace_id = $2::uuid;
