-- Returns all AI insights targeting this developer.
-- $1 workspace_id   uuid
-- $2 subject_id     uuid  (membership_id of the developer)
-- $3 limit          int
-- $4 offset         int
SELECT
  i.id,
  i.type,
  i.severity,
  i.body,
  i.confidence,
  i.source_data_ref,
  i.prompt_key,
  i.prompt_version,
  i.created_at,
  -- Developer-side status (acknowledged / dismissed / unacknowledged)
  dis.status          AS developer_status,
  -- Flag note written by this developer (non-deleted)
  fn.id               AS note_id,
  fn.body             AS note_body,
  fn.shared_with_manager AS note_shared,
  fn.created_at       AS note_created_at,
  fn.updated_at       AS note_updated_at
FROM   insights i
LEFT   JOIN developer_item_status dis
         ON dis.membership_id = $2::uuid
        AND dis.item_type     = 'insight'
        AND dis.item_id       = i.id
LEFT   JOIN flag_notes fn
         ON fn.membership_id = $2::uuid
        AND fn.insight_id    = i.id
        AND fn.deleted_at    IS NULL
WHERE  i.workspace_id  = $1::uuid
  AND  i.subject_type  = 'developer'
  AND  i.subject_id    = $2::uuid
ORDER  BY i.created_at DESC
LIMIT  $3
OFFSET $4
