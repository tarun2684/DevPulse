/* @name ListProjectRepos */
-- Returns all repositories assigned to a project.
-- Joins with repositories for display info (name, platform, monitored).
-- Scoped by workspace_id via the repositories join.
-- Ordered by platform then repository name.
--
-- Parameters:
--   $1  project_id    UUID
--   $2  workspace_id  UUID  (scope guard)
SELECT
  pr.project_id,
  pr.repository_id,
  pr.added_by,
  pr.added_at,
  r.platform,
  r.external_id,
  r.name         AS repository_name,
  r.description  AS repository_description,
  r.html_url,
  r.is_archived,
  r.monitored,
  r.health       AS repository_health
FROM project_repos pr
INNER JOIN repositories r ON r.id = pr.repository_id
WHERE pr.project_id  = $1::uuid
  AND r.workspace_id = $2::uuid
ORDER BY r.platform, r.name ASC;
