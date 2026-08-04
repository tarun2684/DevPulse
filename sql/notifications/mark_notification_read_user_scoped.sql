-- Mark a single notification read (user-scoped, no workspace check).
-- Used by the notification centre PATCH /api/v1/notifications/:id/read.
-- Idempotent: if already read, returns the existing row unchanged (WHERE read=FALSE
-- skipped so the RETURNING clause fires either way via the outer SELECT).
--
-- Implementation: UPDATE only if currently unread; then SELECT to return the
-- current row regardless. This avoids the "no row returned on idempotent replay"
-- problem while keeping the operation atomic.
--
-- $1  id       uuid
-- $2  user_id  uuid
WITH maybe_updated AS (
  UPDATE notifications
  SET    read    = TRUE,
         read_at = now()
  WHERE  id      = $1::uuid
    AND  user_id = $2::uuid
    AND  read    = FALSE
  RETURNING id
)
SELECT
  n.id,
  n.workspace_id,
  n.user_id,
  n.type,
  n.channel,
  n.payload,
  n.source_anomaly_id::text  AS source_anomaly_id,
  n.source_kudos_id::text    AS source_kudos_id,
  n.source_report_id::text   AS source_report_id,
  n.source_insight_id::text  AS source_insight_id,
  n.expires_at,
  n.read,
  n.read_at,
  n.delivered_at,
  n.created_at
FROM notifications n
WHERE n.id      = $1::uuid
  AND n.user_id = $2::uuid;
