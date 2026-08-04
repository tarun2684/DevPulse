-- Returns two result sets in one query:
-- 1. default_recipients: all admin + manager memberships in the workspace
-- 2. project_subscriptions: all project_report_subscriptions rows for the workspace
--
-- $1  workspace_id  uuid
--
-- The service layer merges these into the structured response.
WITH default_recipients AS (
  SELECT
    m.id            AS membership_id,
    m.user_id,
    u.email,
    u.full_name,
    m.role
  FROM memberships m
  JOIN users u ON u.id = m.user_id
  WHERE m.workspace_id = $1::uuid
    AND m.role IN ('admin', 'manager')
    AND m.removed_at IS NULL
  ORDER BY m.role, u.full_name
),
project_subs AS (
  SELECT
    prs.id,
    prs.project_id,
    p.name          AS project_name,
    prs.user_id,
    u.email,
    u.full_name,
    prs.report_type,
    prs.created_at
  FROM project_report_subscriptions prs
  JOIN projects p ON p.id = prs.project_id
  JOIN users    u ON u.id = prs.user_id
  WHERE prs.workspace_id = $1::uuid
  ORDER BY p.name, u.full_name
)
SELECT
  'default'     AS result_type,
  NULL::uuid    AS sub_id,
  NULL::uuid    AS project_id,
  NULL::text    AS project_name,
  membership_id,
  user_id,
  email,
  full_name,
  role,
  NULL::text    AS report_type,
  NULL::timestamptz AS created_at
FROM default_recipients

UNION ALL

SELECT
  'subscription'  AS result_type,
  id              AS sub_id,
  project_id,
  project_name,
  NULL::uuid      AS membership_id,
  user_id,
  email,
  full_name,
  NULL::text      AS role,
  report_type,
  created_at
FROM project_subs;
