-- =============================================================================
-- 0072_totp_recovery_codes.down.sql
-- Reverses 0072_totp_recovery_codes.up.sql
-- =============================================================================

DROP TABLE IF EXISTS security_review_log;

DROP TABLE IF EXISTS totp_recovery_codes;

-- Role label and notification_prefs columns were added idempotently;
-- drop them only if they exist to avoid errors in partial rollbacks.
ALTER TABLE users
  DROP COLUMN IF EXISTS notification_prefs,
  DROP COLUMN IF EXISTS role_label;
