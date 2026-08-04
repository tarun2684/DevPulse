-- =============================================================================
-- 0002_workspace_consent.down.sql
-- Reverses 0002_workspace_consent.up.sql.
-- Must be run before 0001_core_platform.down.sql.
-- =============================================================================

-- Remove FK constraint before dropping workspaces (expand/contract reversal)
ALTER TABLE memberships
  DROP CONSTRAINT IF EXISTS memberships_workspace_fk;

DROP TABLE IF EXISTS invitations CASCADE;
DROP TABLE IF EXISTS workspaces  CASCADE;
