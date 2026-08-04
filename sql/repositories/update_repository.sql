/* @name UpdateRepository */
-- Updates the admin-controlled fields of a repository.
-- Currently these are: monitored (toggle monitoring on/off).
-- Called inside a transaction alongside audit_log write.
--
-- When setting monitored = FALSE, unmonitored_at is stamped.
-- When setting monitored = TRUE,  unmonitored_at is cleared.
-- This preserves the history of when monitoring was last stopped.
--
-- Parameters:
--   $1  repository_id  UUID
--   $2  workspace_id   UUID  (scope guard)
--   $3  monitored      BOOLEAN
UPDATE repositories
SET
  monitored      = $3::boolean,
  unmonitored_at = CASE
                     WHEN $3::boolean = FALSE THEN now()
                     ELSE NULL
                   END,
  updated_at     = now()
WHERE id           = $1::uuid
  AND workspace_id = $2::uuid
RETURNING
  id,
  workspace_id,
  integration_id,
  platform,
  external_id,
  name,
  description,
  default_branch,
  html_url,
  is_archived,
  is_fork,
  is_private,
  monitored,
  unmonitored_at,
  last_sync_at,
  health,
  created_at,
  updated_at;
