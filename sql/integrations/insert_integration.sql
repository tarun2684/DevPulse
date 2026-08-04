/* @name InsertIntegration */
-- Creates a new integration row after OAuth or PAT validation succeeds.
-- Called inside the transaction that also writes the audit_log entry.
-- token_ref is the vault path — the raw secret is stored in the vault
-- BEFORE this query runs (Rules §5.4.3: no I/O inside a DB transaction).
--
-- Parameters:
--   $1   id                   UUID   (pre-generated so vault key can use it)
--   $2   workspace_id         UUID
--   $3   platform             TEXT   ('github' | 'gitlab')
--   $4   scope                TEXT   ('org' | 'group' | 'personal')
--   $5   external_account_id  TEXT
--   $6   external_account_name TEXT
--   $7   external_account_url  TEXT | NULL
--   $8   avatar_url           TEXT | NULL
--   $9   token_ref            TEXT
--   $10  token_type           TEXT   ('oauth' | 'pat')
INSERT INTO integrations (
  id,
  workspace_id,
  platform,
  scope,
  external_account_id,
  external_account_name,
  external_account_url,
  avatar_url,
  token_ref,
  token_type,
  health,
  last_used_at
)
VALUES (
  $1::uuid,
  $2::uuid,
  $3::text,
  $4::text,
  $5::text,
  $6::text,
  $7::text,
  $8::text,
  $9::text,
  $10::text,
  'connected',
  now()
)
RETURNING
  id,
  workspace_id,
  platform,
  scope,
  external_account_id,
  external_account_name,
  external_account_url,
  avatar_url,
  token_ref,
  token_type,
  health,
  last_health_check_at,
  last_used_at,
  disconnected_at,
  installed_at,
  updated_at;
