/* @name DisconnectIntegration */
-- Soft-deletes an integration by setting disconnected_at.
-- Historical repository data is retained (PRD §1.4 "disconnect without data loss").
-- The partial unique index on active integrations lifts after this, allowing
-- the same account to be reconnected in the future.
-- Webhooks deregistration happens in a background job (Module 2.1).
--
-- Parameters:
--   $1  integration_id  UUID
--   $2  workspace_id    UUID  (scope guard)
UPDATE integrations
SET
  health          = 'disconnected',
  disconnected_at = now(),
  updated_at      = now()
WHERE id             = $1::uuid
  AND workspace_id   = $2::uuid
  AND disconnected_at IS NULL
RETURNING
  id,
  workspace_id,
  platform,
  scope,
  external_account_id,
  external_account_name,
  health,
  disconnected_at,
  updated_at;
