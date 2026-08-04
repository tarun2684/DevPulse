/* @name UpdateIntegrationTokenRef */
-- Rotates the token_ref after a successful reconnect / re-authentication.
-- The vault secret at the existing token_ref is overwritten with the new
-- token BEFORE this query runs (vault write outside the DB transaction —
-- Rules §5.4.3).  token_ref itself stays the same path; only the vault
-- value changes.  Health is reset to 'connected'.
--
-- Parameters:
--   $1  integration_id  UUID
UPDATE integrations
SET
  health               = 'connected',
  last_health_check_at = now(),
  last_used_at         = now(),
  updated_at           = now()
WHERE id             = $1::uuid
  AND disconnected_at IS NULL
RETURNING
  id,
  workspace_id,
  platform,
  scope,
  external_account_id,
  external_account_name,
  health,
  last_health_check_at,
  updated_at;
