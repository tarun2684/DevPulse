-- Hard-delete the subscription. workspace_id guard prevents cross-workspace deletes.
-- $1  id            uuid
-- $2  workspace_id  uuid
DELETE FROM project_report_subscriptions
WHERE id           = $1::uuid
  AND workspace_id = $2::uuid
RETURNING id, project_id, user_id, report_type;
