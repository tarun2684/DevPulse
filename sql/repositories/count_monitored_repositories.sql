/* @name CountMonitoredRepositories */
-- Returns the number of currently monitored repositories in a workspace.
-- Used by the plan-limit enforcement before setting monitored = TRUE.
-- Only counts active (non-disconnected integration) repos to avoid counting
-- repos from integrations the admin has already removed.
--
-- Parameters:
--   $1  workspace_id  UUID
SELECT COUNT(*)::integer AS monitored_count
FROM repositories r
INNER JOIN integrations i ON i.id = r.integration_id
WHERE r.workspace_id  = $1::uuid
  AND r.monitored     = TRUE
  AND i.disconnected_at IS NULL;
