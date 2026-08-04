/* @name FindWorkspaceByIdForUser */
-- Fetches a workspace joined with the requesting user's membership role.
-- Returns NULL when:
--   - the workspace does not exist
--   - the workspace is soft-deleted
--   - the user is not an active member of the workspace
-- All three cases surface as 404 to prevent workspace enumeration (Rules §8.2).
--
-- Parameters:
--   $1  workspace_id  UUID
--   $2  user_id       UUID  (the requesting user)
SELECT
  w.id,
  w.slug,
  w.name,
  w.timezone,
  w.industry_tag,
  w.logo_url,
  w.logo_storage_key,
  w.retention_months,
  w.working_days,
  w.daily_report_time,
  w.weekly_digest_day,
  w.report_channels,
  w.weekend_skip,
  w.pseudonymise,
  w.created_at,
  w.updated_at,
  m.id   AS membership_id,
  m.role AS my_role
FROM workspaces w
INNER JOIN memberships m
  ON  m.workspace_id = w.id
  AND m.user_id      = $2::uuid
  AND m.status       = 'active'
WHERE w.id         = $1::uuid
  AND w.deleted_at IS NULL;
