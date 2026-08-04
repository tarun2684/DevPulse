-- Used to verify ownership before delete and to populate audit entry.
-- $1  id            uuid
-- $2  workspace_id  uuid
SELECT
  prs.id,
  prs.workspace_id,
  prs.project_id,
  p.name  AS project_name,
  prs.user_id,
  u.email,
  prs.report_type,
  prs.created_at
FROM project_report_subscriptions prs
JOIN projects p ON p.id = prs.project_id
JOIN users    u ON u.id = prs.user_id
WHERE prs.id           = $1::uuid
  AND prs.workspace_id = $2::uuid;
