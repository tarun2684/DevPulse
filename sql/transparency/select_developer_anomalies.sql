-- Returns all anomalies targeting this developer.
-- subject_type = 'developer', subject_id = membership_id.
-- $1 workspace_id   uuid
-- $2 subject_id     uuid  (membership_id of the developer)
-- $3 limit          int
-- $4 offset         int
SELECT
  a.id,
  a.type,
  a.severity,
  a.detail,
  a.detected_at,
  -- Developer-side status (acknowledged / dismissed / unacknowledged)
  dis.status          AS developer_status,
  -- Flag note written by this developer (non-deleted)
  fn.id               AS note_id,
  fn.body             AS note_body,
  fn.shared_with_manager AS note_shared,
  fn.created_at       AS note_created_at,
  fn.updated_at       AS note_updated_at
FROM   anomalies a
LEFT   JOIN developer_item_status dis
         ON dis.membership_id = $2::uuid
        AND dis.item_type     = 'anomaly'
        AND dis.item_id       = a.id
LEFT   JOIN flag_notes fn
         ON fn.membership_id = $2::uuid
        AND fn.anomaly_id    = a.id
        AND fn.deleted_at    IS NULL
WHERE  a.workspace_id  = $1::uuid
  AND  a.subject_type  = 'developer'
  AND  a.subject_id    = $2::uuid
ORDER  BY a.detected_at DESC
LIMIT  $3
OFFSET $4
