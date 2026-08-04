/* @name FindBotAccountById */
-- Fetches a single bot account entry, scoped to the workspace.
--
-- Parameters:
--   $1  bot_account_id  UUID
--   $2  workspace_id    UUID
SELECT id, workspace_id, identifier, note, created_by, created_at
FROM bot_accounts
WHERE id           = $1::uuid
  AND workspace_id = $2::uuid;
