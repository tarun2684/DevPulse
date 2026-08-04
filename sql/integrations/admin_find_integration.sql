-- admin_find_integration.sql
-- Returns a single integration row with monitored repository count.
-- token_ref excluded (Rules §11.1.5).
--
-- Parameters:
--   $1  integration_id  uuid
--   $2  workspace_id    uuid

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
WHERE i.id           = $1::uuid
  AND i.workspace_id = $2::uuid
GROUP BY i.id;
