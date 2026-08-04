/* @name FindWorkspaceBySlug */
-- Lookup by slug.  Used during slug-uniqueness check in workspace creation
-- and for any future slug-based routing.
-- Includes deleted workspaces intentionally: a deleted workspace's slug
-- remains reserved so it cannot be reused by a new workspace.
--
-- Parameters:
--   $1  slug  TEXT
SELECT
  id,
  slug,
  name,
  deleted_at
FROM workspaces
WHERE slug = $1::text;
