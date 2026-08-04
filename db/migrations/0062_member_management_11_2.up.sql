-- =============================================================================
-- 0062_member_management_11_2.up.sql
-- PRD Module 11.2 — Member Management (admin UX endpoints)
--
-- Adds two columns to memberships:
--
--   removed_at   — timestamp when the membership was set to status='removed'.
--                  Enables the admin list to show "removed on <date>" without
--                  an extra audit_log lookup.
--
--   admin_notes  — free-text notes entered by an admin about the member.
--                  Private to admins; not surfaced to the member themselves.
--                  Capped at 2000 characters via CHECK constraint.
--
-- No new tables — leave_entries, git_identities, invitations all already exist.
--
-- Expand/contract: both columns are additive (nullable / no DEFAULT required).
--
-- Depends on: 0001_core_platform.up.sql (memberships)
-- Down: 0062_member_management_11_2.down.sql
-- =============================================================================

ALTER TABLE memberships
  ADD COLUMN IF NOT EXISTS removed_at   TIMESTAMPTZ;

ALTER TABLE memberships
  ADD COLUMN IF NOT EXISTS admin_notes  TEXT
    CONSTRAINT memberships_admin_notes_length
      CHECK (admin_notes IS NULL OR length(admin_notes) <= 2000);

-- Fast lookup: list members removed within a date range (admin housekeeping view).
CREATE INDEX IF NOT EXISTS memberships_removed_at_idx
  ON memberships (workspace_id, removed_at)
  WHERE removed_at IS NOT NULL;
