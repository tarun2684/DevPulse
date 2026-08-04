/* @name FindIntegrationById */
-- Fetches a single integration by UUID.
-- Scoped by workspace_id to prevent cross-workspace access.
-- Returns rows regardless of disconnected_at so audit/history queries work;
-- service layer decides what to do with disconnected integrations.
--
-- Parameters:
--   $1  integration_id  UUID
--   $2  workspace_id    UUID
SELECT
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
  updated_at
FROM integrations
WHERE id           = $1::uuid
  AND workspace_id = $2::uuid;
