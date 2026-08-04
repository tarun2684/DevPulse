-- Count of unread notifications for a user, used for the badge in the
-- notification centre header. Optional workspace and date filters match
-- the list query so the badge count stays consistent with a filtered view.
--
-- $1  user_id       uuid
-- $2  workspace_id  uuid  (NULL = across all workspaces)
-- $3  from_date     timestamptz (NULL = no lower bound)
-- $4  to_date       timestamptz (NULL = no upper bound)
SELECT count(*)::int AS unread_count
FROM notifications
WHERE user_id  = $1::uuid
  AND read     = FALSE
  AND ($2::uuid        IS NULL OR workspace_id = $2::uuid)
  AND ($3::timestamptz IS NULL OR created_at  >= $3::timestamptz)
  AND ($4::timestamptz IS NULL OR created_at  <= $4::timestamptz);
