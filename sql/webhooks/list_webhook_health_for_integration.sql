-- list_webhook_health_for_integration.sql
-- Per-repository webhook status for an integration.
-- secret_ref excluded (Rules §11.1.5).
--
-- Parameters:
--   $1  integration_id  uuid
--   $2  workspace_id    uuid

SELECT
  w.id                    AS webhook_id,
  w.repository_id,
  r.name                  AS repository_name,
  r.platform,
  r.html_url,
  w.registration_status,
  w.delivery_health,
  w.consecutive_failures,
  w.last_delivery_at,
  w.last_failure_at,
  w.last_attempt_at,
  w.retry_after,
  w.created_at,
  w.updated_at
FROM webhooks w
JOIN repositories r
  ON r.id           = w.repository_id
 AND r.workspace_id = w.workspace_id
WHERE w.integration_id = $1::uuid
  AND w.workspace_id   = $2::uuid
ORDER BY r.name ASC, w.created_at ASC;
