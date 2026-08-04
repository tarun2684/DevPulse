-- Mark a notification read and capture the timestamp.
-- Sets both read=TRUE and read_at=now() atomically.
-- Scoped to (id, user_id, workspace_id) — ownership check.
-- Returns NULL when not found (ownership mismatch or already-deleted).
-- $1 id            uuid
-- $2 user_id       uuid
-- $3 workspace_id  uuid
UPDATE notifications
SET
  read    = TRUE,
  read_at = now()
WHERE id           = $1::uuid
  AND user_id      = $2::uuid
  AND workspace_id = $3::uuid
  AND read         = FALSE
RETURNING
  id, workspace_id, user_id, type, channel, payload,
  source_anomaly_id::text AS source_anomaly_id,
  source_kudos_id::text   AS source_kudos_id,
  source_report_id::text  AS source_report_id,
  source_insight_id::text AS source_insight_id,
  expires_at, read, read_at, delivered_at, created_at;
