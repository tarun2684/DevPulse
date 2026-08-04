/* @name ListIntegrationsForWorkspace */
-- Returns all integrations for a workspace, including disconnected ones
-- so the UI can show history and offer reconnect.
-- Ordered by installed_at so the list is stable across page refreshes.
--
-- Parameters:
--   $1  workspace_id  UUID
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
WHERE workspace_id = $1::uuid
ORDER BY installed_at ASC;
