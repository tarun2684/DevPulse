-- Fetch a single notification row by id, scoped to the owning user for
-- ownership verification before mark-read (Rules §8.1.5 — do not return data
-- not declared in the OpenAPI schema; also prevents id enumeration).
-- Returns NULL (no row) when the id doesn't exist or belongs to a different user.

SELECT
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
  created_at
FROM notifications
WHERE id          = $1::uuid
  AND user_id     = $2::uuid
  AND workspace_id = $3::uuid;
