-- list_webhook_failures_for_integration.sql
-- Paginated webhook failures for an integration (30-day retention, cursor on id DESC).
--
-- Parameters:
--   $1  integration_id  uuid
--   $2  workspace_id    uuid
--   $3  cursor_id       bigint  (NULL for first page)
--   $4  page_size       integer (max 100)

SELECT
  wf.id,
  wf.repository_id,
  r.name          AS repository_name,
  wf.webhook_id,
  wf.failure_type,
  wf.platform_status,
  wf.error_message,
  wf.attempt_number,
  wf.platform_event_id,
  wf.created_at
FROM webhook_failures wf
JOIN repositories r
  ON r.id           = wf.repository_id
 AND r.workspace_id = wf.workspace_id
WHERE wf.integration_id = $1::uuid
  AND wf.workspace_id   = $2::uuid
  AND wf.created_at    >= now() - INTERVAL '30 days'
  AND ($3::bigint IS NULL OR wf.id < $3::bigint)
ORDER BY wf.id DESC
LIMIT LEAST($4::integer, 100);
