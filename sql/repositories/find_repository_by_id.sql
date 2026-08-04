/* @name FindRepositoryById */
-- Fetches a single repository, scoped to the workspace to prevent
-- cross-workspace access.
--
-- Parameters:
--   $1  repository_id  UUID
--   $2  workspace_id   UUID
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
  -- Integration display name for context
  i.external_account_name AS integration_account_name
FROM repositories r
INNER JOIN integrations i ON i.id = r.integration_id
WHERE r.id           = $1::uuid
  AND r.workspace_id = $2::uuid;
