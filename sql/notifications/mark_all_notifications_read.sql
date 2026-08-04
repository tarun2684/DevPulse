-- Mark ALL unread notifications as read for a (user, workspace) pair.
-- Scoped to workspace so a user in multiple workspaces only clears one at a time.
-- Returns the count of rows updated for the response body.

UPDATE notifications
SET    read = TRUE
WHERE  user_id      = $1::uuid
  AND  workspace_id = $2::uuid
  AND  read         = FALSE;
