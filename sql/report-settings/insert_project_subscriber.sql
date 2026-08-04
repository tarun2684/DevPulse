-- $1  workspace_id  uuid
-- $2  project_id    uuid
-- $3  user_id       uuid
-- $4  report_type   text ('daily' | 'weekly' | 'both')
INSERT INTO project_report_subscriptions
  (workspace_id, project_id, user_id, report_type)
VALUES
  ($1::uuid, $2::uuid, $3::uuid, $4)
ON CONFLICT (project_id, user_id, report_type) DO NOTHING
RETURNING id, workspace_id, project_id, user_id, report_type, created_at;
