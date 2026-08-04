/* @name ListRepositoriesForIntegration */
-- Returns repositories for a specific integration with optional filters.
-- Supports filtering by monitored state, archived inclusion, and name search.
-- Cursor-paginated (keyed on name + id for stable ordering).
--
-- Filter semantics:
--   $3 monitored_filter   NULL=all, TRUE=monitored only, FALSE=unmonitored only
--   $4 include_archived   NULL/TRUE=include archived, FALSE=exclude archived
--   $5 name_search        NULL=no filter, TEXT=ILIKE '%text%' (safe param bind)
--   $6 cursor_name        NULL=first page
--   $7 cursor_id          NULL=first page
--   $8 page_size          max 200
--
-- Parameters:
--   $1  integration_id    UUID
--   $2  workspace_id      UUID  (scope guard)
--   $3  monitored_filter  BOOLEAN | NULL
--   $4  include_archived  BOOLEAN | NULL
--   $5  name_search       TEXT | NULL
--   $6  cursor_name       TEXT | NULL
--   $7  cursor_id         UUID | NULL
--   $8  page_size         INTEGER
SELECT
  r.id,
  r.workspace_id,
  r.integration_id,
  r.platform,
  r.external_id,
  r.name,
  r.description,
  r.default_branch,
  r.html_url,
  r.is_archived,
  r.is_fork,
  r.is_private,
  r.monitored,
  r.unmonitored_at,
  r.last_sync_at,
  r.health,
  r.created_at,
  r.updated_at
FROM repositories r
WHERE r.integration_id = $1::uuid
  AND r.workspace_id   = $2::uuid
  AND ($3::boolean IS NULL OR r.monitored   = $3::boolean)
  AND ($4::boolean IS NULL OR $4 = TRUE  OR r.is_archived = FALSE)
  AND ($5::text    IS NULL OR r.name ILIKE '%' || $5::text || '%')
  AND ($6::text    IS NULL OR $7::uuid IS NULL
       OR (r.name, r.id) > ($6::text, $7::uuid))
ORDER BY r.name ASC, r.id ASC
LIMIT LEAST($8::integer, 200);
