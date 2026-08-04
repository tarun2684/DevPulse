/* @name DeleteRepository */
-- Removes a repository from the workspace.
-- The CASCADE on FK constraints automatically removes:
--   - exclusion_rules WHERE repository_id = this id
--   - project_repos WHERE repository_id = this id
--   - webhooks WHERE repository_id = this id (if FK exists)
-- Historical raw_events and aggregates are NOT affected (no FK to repositories).
-- Called inside a transaction alongside audit_log write.
--
-- Parameters:
--   $1  repository_id  UUID
--   $2  workspace_id   UUID  (scope guard)
DELETE FROM repositories
WHERE id           = $1::uuid
  AND workspace_id = $2::uuid
RETURNING id;
