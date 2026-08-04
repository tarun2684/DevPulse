-- Returns jobs whose artifacts have passed their expiry and need cleanup.
-- $1  now  TIMESTAMPTZ
-- Partial index export_jobs_cleanup_idx (WHERE status IN ('ready','failed'))
-- makes this query fast even on large tables.
SELECT
  id,
  workspace_id,
  artifact_url,
  status
FROM export_jobs
WHERE expires_at < $1::timestamptz
  AND status IN ('ready', 'failed')
ORDER BY expires_at ASC
LIMIT 500;
