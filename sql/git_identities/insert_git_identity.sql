/* @name InsertGitIdentity */
-- Links a git handle to a workspace member.
-- Called inside a transaction alongside the audit_log write.
-- The UNIQUE index on (workspace_id, platform, LOWER(handle)) prevents
-- the same handle from being claimed by two different members.
--
-- Parameters:
--   $1  workspace_id       UUID
--   $2  membership_id      UUID
--   $3  platform           TEXT  ('github' | 'gitlab')
--   $4  handle             TEXT  (git username, stored as-is)
--   $5  external_user_id   TEXT | NULL  (platform numeric ID if known)
INSERT INTO git_identities (workspace_id, membership_id, platform, handle, external_user_id)
VALUES ($1::uuid, $2::uuid, $3::text, $4::text, $5::text)
RETURNING id, workspace_id, membership_id, platform, handle, external_user_id, created_at;
