/* @name GetWorkspaceRetentionCutoffs */
-- Returns each active workspace's configured retention cutoff timestamp.
-- Used by the partition manager to determine the global safe-to-drop threshold
-- (a partition can be dropped only when its date is past ALL workspaces' cutoffs).
-- Used by the enforcement worker to know each workspace's exact delete boundary.
--
-- excluded_workspace_id: optional; set to a specific UUID when only one
-- workspace's cutoff is needed (enforcement worker per-workspace mode).
-- Set to a random/impossible UUID to get all workspaces.
--
-- Parameters:
--   $1  exclude_deleted  BOOLEAN  (TRUE = only active workspaces)
SELECT
  id                                   AS workspace_id,
  retention_months,
  now() - (retention_months * INTERVAL '1 month')  AS cutoff_ts,
  timezone
FROM workspaces
WHERE ($1::boolean IS FALSE OR deleted_at IS NULL)
ORDER BY retention_months ASC;
