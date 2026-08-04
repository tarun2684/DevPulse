/* @name InsertBotAccount */
-- Flags a git username or email as an automated account.
-- The UNIQUE index is on LOWER(identifier) so 'DependaBot' and 'dependabot'
-- cannot coexist in the same workspace.
-- Called inside a transaction alongside audit_log write.
--
-- Parameters:
--   $1  workspace_id  UUID
--   $2  identifier    TEXT  (username or email)
--   $3  note          TEXT | NULL
--   $4  created_by    UUID
INSERT INTO bot_accounts (workspace_id, identifier, note, created_by)
VALUES ($1::uuid, $2::text, $3::text, $4::uuid)
RETURNING id, workspace_id, identifier, note, created_by, created_at;
