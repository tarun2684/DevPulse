-- select_workspace_with_flags.sql
-- Module 11.1 — GET /workspaces/:id (admin + manager view).
--
-- Returns workspace settings, workspace_flags, and a summarised holiday count
-- for the current calendar year (used by the admin settings overview card).
--
-- Parameters:
--   $1  workspace_id  UUID
--   $2  user_id       UUID  — caller must be an active member (404 for non-members)
--
-- Rules §5.2.6 — columns listed explicitly (no SELECT *).
-- Rules §5.2.7 — single round-trip for workspace + flags + holiday count.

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
  w.status,
  w.delete_at,
  w.deleted_at,
  w.created_at,
  w.updated_at,
  m.id        AS membership_id,
  m.role      AS my_role,
  -- workspace_flags (LEFT JOIN so missing row = defaults)
  COALESCE(wf.leaderboard_enabled,    TRUE)  AS leaderboard_enabled,
  COALESCE(wf.developer_card_enabled, TRUE)  AS developer_card_enabled,
  COALESCE(wf.pseudonymise_names,     FALSE) AS pseudonymise_names,
  wf.updated_at                              AS flags_updated_at,
  -- holiday count for current calendar year
  (
    SELECT COUNT(*)::int
    FROM   holiday_calendar hc
    WHERE  hc.workspace_id = w.id
      AND  EXTRACT(year FROM hc.date) = EXTRACT(year FROM CURRENT_DATE)
  )                                          AS holiday_count_this_year
FROM workspaces w
INNER JOIN memberships m
  ON  m.workspace_id = w.id
  AND m.user_id      = $2::uuid
  AND m.status       = 'active'
LEFT JOIN workspace_flags wf
  ON  wf.workspace_id = w.id
WHERE w.id         = $1::uuid
  AND w.deleted_at IS NULL;
