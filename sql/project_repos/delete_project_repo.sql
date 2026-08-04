/* @name DeleteProjectRepo */
-- Removes a repository from a project.
-- workspace_id scope guard applied via the repositories join.
-- Called inside a transaction alongside audit_log.
--
-- Parameters:
--   $1  project_id     UUID
--   $2  repository_id  UUID
--   $3  workspace_id   UUID  (scope guard)
DELETE FROM project_repos pr
USING repositories r
WHERE pr.project_id    = $1::uuid
  AND pr.repository_id = $2::uuid
  AND r.id             = pr.repository_id
  AND r.workspace_id   = $3::uuid
RETURNING pr.project_id, pr.repository_id, pr.added_by, pr.added_at;
