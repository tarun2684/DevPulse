/* @name ListProjectsForWorkspace */
-- Returns projects for a workspace with optional status filter and
-- cursor-based pagination keyed on (name, id).
-- Includes live member_count and repo_count per project.
-- Ordered alphabetically by name then id for stable pagination.
--
-- Filter semantics:
--   $2  status_filter  NULL = all statuses; TEXT = exact match
--   $3  cursor_name    NULL = first page
--   $4  cursor_id      NULL = first page
--   $5  page_size      capped at 100 (Rules §5.3.3)
--
-- Parameters:
--   $1  workspace_id   UUID
--   $2  status_filter  TEXT | NULL
--   $3  cursor_name    TEXT | NULL
--   $4  cursor_id      UUID | NULL
--   $5  page_size      INTEGER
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
WHERE p.workspace_id   = $1::uuid
  AND ($2::text IS NULL OR p.status = $2::text)
  AND ($3::text IS NULL OR $4::uuid IS NULL
       OR (p.name, p.id) > ($3::text, $4::uuid))
ORDER BY p.name ASC, p.id ASC
LIMIT LEAST($5::integer, 100);
