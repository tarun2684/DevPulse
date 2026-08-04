/* @name ListIntegrationsDueHealthCheck */
-- Returns active integrations whose health check is overdue.
-- Used by the hourly maintenance job to know which integrations to probe.
-- "Overdue" means: last_health_check_at IS NULL or older than 30 minutes.
-- Processes in batches of 50 to avoid overwhelming platform rate limits.
-- Ordered NULLS FIRST so newly-added integrations are checked before ones
-- with older health checks.
--
-- Parameters:
--   $1  stale_threshold_minutes  INTEGER  (pass 30 from the job)
--   $2  batch_limit              INTEGER  (pass 50 from the job)
SELECT
  id,
  workspace_id,
  platform,
  token_ref,
  token_type,
  health,
  last_health_check_at
FROM integrations
WHERE disconnected_at IS NULL
  AND (
    last_health_check_at IS NULL
    OR last_health_check_at < now() - ($1::integer * INTERVAL '1 minute')
  )
ORDER BY last_health_check_at NULLS FIRST
LIMIT $2::integer;
