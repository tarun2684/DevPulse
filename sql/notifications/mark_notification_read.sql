-- Mark one notification as read.
-- Scoped to (id, user_id, workspace_id) — cannot mark another user's notification.
-- Returns the updated row so the controller can confirm the update happened;
-- returns no rows if ownership check fails (treated as 404 at service layer).

UPDATE notifications
SET    read = TRUE
WHERE  id           = $1::uuid
  AND  user_id      = $2::uuid
  AND  workspace_id = $3::uuid
RETURNING
  id,
  workspace_id,
  user_id,
  type,
  channel,
  payload,
  source_anomaly_id::text  AS source_anomaly_id,
  source_kudos_id::text    AS source_kudos_id,
  source_report_id::text   AS source_report_id,
  source_insight_id::text  AS source_insight_id,
  expires_at,
  read,
  delivered_at,
  created_at;
