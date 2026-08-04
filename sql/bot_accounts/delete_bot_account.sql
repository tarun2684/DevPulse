/* @name DeleteBotAccount */
-- Removes a bot account flag.
-- Returns the deleted row so the service can write an audit event with
-- the identifier that was removed.
-- Called inside a transaction alongside audit_log write.
--
-- Parameters:
--   $1  bot_account_id  UUID
--   $2  workspace_id    UUID  (scope guard)
DELETE FROM bot_accounts
WHERE id           = $1::uuid
  AND workspace_id = $2::uuid
RETURNING id, workspace_id, identifier, note, created_by, created_at;
