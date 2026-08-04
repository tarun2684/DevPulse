-- admin_list_integrations.sql
-- Returns all integrations for a workspace with a count of currently monitored repositories.
-- token_ref is intentionally excluded — service layer never exposes it (Rules §11.1.5).
--
-- Parameters:
--   $1  workspace_id  uuid

SELECT
  i.id,
  i.workspace_id,
  i.platform,
  i.scope,
  i.external_account_id,
  i.external_account_name,
  i.external_account_url,
  i.avatar_url,
  i.token_type,
  i.health,
  i.last_health_check_at,
  i.last_used_at,
  i.disconnected_at,
  i.installed_at,
  i.updated_at,
  COUNT(r.id) FILTER (WHERE r.monitored = true) AS count_of_monitored_repositories
FROM integrations i
LEFT JOIN repositories r
       ON r.integration_id = i.id
      AND r.workspace_id   = i.workspace_id
WHERE i.workspace_id = $1::uuid
GROUP BY i.id
ORDER BY i.installed_at ASC;
