/* @name ListRepositoriesForWorkspace */
-- Returns repositories across all integrations for a workspace.
-- Joins with integrations so the account name is available for grouping.
-- Excludes repos from disconnected integrations by default
-- ($9 include_disconnected = TRUE to override).
--
-- Parameters:
--   $1  workspace_id         UUID
--   $2  platform_filter      TEXT | NULL   ('github' | 'gitlab' | NULL = all)
--   $3  monitored_filter     BOOLEAN | NULL
--   $4  include_archived     BOOLEAN | NULL  (NULL/TRUE = include, FALSE = exclude)
--   $5  name_search          TEXT | NULL
--   $6  include_disconnected BOOLEAN | NULL  (NULL/FALSE = active integrations only)
--   $7  cursor_name          TEXT | NULL
--   $8  cursor_id            UUID | NULL
--   $9  page_size            INTEGER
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
  r.updated_at,
  i.external_account_name AS integration_account_name,
  i.health                AS integration_health
FROM repositories r
INNER JOIN integrations i ON i.id = r.integration_id
WHERE r.workspace_id        = $1::uuid
  AND ($2::text    IS NULL  OR r.platform   = $2::text)
  AND ($3::boolean IS NULL  OR r.monitored  = $3::boolean)
  AND ($4::boolean IS NULL  OR $4 = TRUE    OR r.is_archived = FALSE)
  AND ($5::text    IS NULL  OR r.name ILIKE '%' || $5::text || '%')
  AND ($6::boolean IS TRUE  OR i.disconnected_at IS NULL)
  AND ($7::text    IS NULL  OR $8::uuid IS NULL
       OR (r.name, r.id) > ($7::text, $8::uuid))
ORDER BY r.platform, r.name ASC, r.id ASC
LIMIT LEAST($9::integer, 200);
