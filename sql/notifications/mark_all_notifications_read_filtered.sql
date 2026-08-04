-- Mark all unread notifications read for a user, with optional workspace and
-- type filters. Used by POST /api/v1/notifications/read-all.
-- Returns the count of rows actually updated (rows that were unread).
--
-- $1  user_id       uuid
-- $2  workspace_id  uuid  (NULL = across all workspaces)
-- $3  type_filter   text  (NULL = all types)
WITH updated AS (
  UPDATE notifications
  SET    read    = TRUE,
         read_at = now()
  WHERE  user_id = $1::uuid
    AND  read    = FALSE
    AND  ($2::uuid IS NULL OR workspace_id = $2::uuid)
    AND  ($3::text IS NULL OR type         = $3::text)
  RETURNING id
)
SELECT count(*)::int AS updated_count FROM updated;
