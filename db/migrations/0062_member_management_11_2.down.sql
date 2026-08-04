-- =============================================================================
-- 0062_member_management_11_2.down.sql
-- Reverses 0062_member_management_11_2.up.sql
-- =============================================================================

DROP INDEX IF EXISTS memberships_removed_at_idx;

ALTER TABLE memberships
  DROP COLUMN IF EXISTS admin_notes;

ALTER TABLE memberships
  DROP COLUMN IF EXISTS removed_at;
