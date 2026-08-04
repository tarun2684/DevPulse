/* @name ListBotAccountsForWorkspace */
-- Returns all bot account flags for a workspace, alphabetically by identifier.
--
-- Parameters:
--   $1  workspace_id  UUID
SELECT id, workspace_id, identifier, note, created_by, created_at
FROM bot_accounts
WHERE workspace_id = $1::uuid
ORDER BY identifier ASC;
