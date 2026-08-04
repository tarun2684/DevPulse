/* @name UpdateIntegrationHealth */
-- Updates the health badge and last_health_check_at timestamp.
-- Called by the health-check maintenance job and the manual trigger endpoint.
-- Must be called inside a transaction with the audit_log write.
--
-- Parameters:
--   $1  integration_id       UUID
--   $2  health               TEXT  ('connected' | 'token_expired' | 'webhook_error')
--   $3  last_used_at         TIMESTAMPTZ | NULL  (updated on 200 responses only)
UPDATE integrations
SET
  health               = $2::text,
  last_health_check_at = now(),
  last_used_at         = COALESCE($3::timestamptz, last_used_at),
  updated_at           = now()
WHERE id             = $1::uuid
  AND disconnected_at IS NULL
RETURNING
  id,
  workspace_id,
  platform,
  health,
  last_health_check_at,
  last_used_at,
  updated_at;
