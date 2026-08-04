/* @name ListExclusionRulesForWorkspace */
-- Returns exclusion rules for a workspace with optional filters.
--
-- Filter semantics:
--   $2 type_filter        NULL = all types; TEXT = exact match
--   $3 scope_filter       NULL = all scopes
--                         'global'   → repository_id IS NULL
--                         'per_repo' → repository_id IS NOT NULL
--   $4 repository_id_filter  only meaningful when scope_filter = 'per_repo'
--                             NULL = all per-repo rules
--                             UUID = only rules for that specific repository
--
-- Ordered by type then creation date for stable display.
--
-- Parameters:
--   $1  workspace_id        UUID
--   $2  type_filter         TEXT | NULL
--   $3  scope_filter        TEXT | NULL  ('global' | 'per_repo' | NULL)
--   $4  repository_id_filter UUID | NULL
SELECT
  id, workspace_id, repository_id, type, value, description, created_by, created_at
FROM exclusion_rules
WHERE workspace_id = $1::uuid
  AND ($2::text IS NULL OR type = $2::text)
  AND (
    $3::text IS NULL
    OR ($3::text = 'global'   AND repository_id IS NULL)
    OR ($3::text = 'per_repo' AND repository_id IS NOT NULL
        AND ($4::uuid IS NULL OR repository_id = $4::uuid))
  )
ORDER BY type, created_at ASC;
