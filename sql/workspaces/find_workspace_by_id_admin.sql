/* @name FindWorkspaceByIdAdmin */
-- Fetches a workspace by ID without a membership join.
-- Used internally by services that already verified the caller's membership
-- (e.g. update and delete flows where the RbacGuard has already confirmed
-- the admin role and the workspace was fetched for the prior-state snapshot).
-- Includes the raw logo_storage_key for cleanup after logo removal.
--
-- Parameters:
--   $1  workspace_id  UUID
SELECT
  id,
  slug,
  name,
  timezone,
  industry_tag,
  logo_url,
  logo_storage_key,
  retention_months,
  working_days,
  daily_report_time,
  weekly_digest_day,
  report_channels,
  weekend_skip,
  pseudonymise,
  deleted_at,
  created_at,
  updated_at
FROM workspaces
WHERE id = $1::uuid;
