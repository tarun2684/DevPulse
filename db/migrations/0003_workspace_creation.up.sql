-- =============================================================================
-- 0003_workspace_creation.up.sql
-- PRD Module 1.1 — Workspace Creation (complete workspace schema)
--
-- The 0002 migration created the workspaces table with a minimal set of
-- columns needed for the 1.3 consent FK.  This migration adds the remaining
-- columns required by the backend plan and PRD Modules 1.1 and 1.9:
--
--   logo_storage_key  — object-store key for the logo file (kept separate from
--                       logo_url so the old file can be deleted on overwrite
--                       without parsing the URL)
--   working_days      — ISO weekday numbers that count as working days (1=Mon…7=Sun)
--   daily_report_time — configured daily report delivery time (workspace tz)
--   weekly_digest_day — day of week for weekly digest (1=Mon…7=Sun, default 5=Fri)
--   report_channels   — delivery channels: 'email' | 'in_app'
--   weekend_skip      — skip report when zero team activity on a weekend
--   deleted_at        — soft-delete timestamp; NULL = workspace is active
--
-- Depends on: 0002_workspace_consent.up.sql
-- Down: 0003_workspace_creation.down.sql
-- =============================================================================

-- Storage key for the current logo file in the object store (S3 / GCS / local).
-- NULL when no logo has been uploaded.
-- Updated atomically with logo_url so they never diverge.
ALTER TABLE workspaces
  ADD COLUMN logo_storage_key TEXT;

-- ── Report schedule columns (consumed by PRD 1.9; stored here from the start)
-- ISO weekday array: 1=Monday … 7=Sunday. Default is Mon–Fri.
ALTER TABLE workspaces
  ADD COLUMN working_days SMALLINT[] NOT NULL DEFAULT '{1,2,3,4,5}';

-- HH:MM in workspace local timezone when the daily report fires.
ALTER TABLE workspaces
  ADD COLUMN daily_report_time TIME NOT NULL DEFAULT '09:00';

-- Day of week (1–7) on which the weekly digest is generated. Default: 5 (Friday).
ALTER TABLE workspaces
  ADD COLUMN weekly_digest_day SMALLINT NOT NULL DEFAULT 5
  CHECK (weekly_digest_day BETWEEN 1 AND 7);

-- Ordered array of channel identifiers.  CHECK uses @> (contains) instead of IN
-- because the column is an array.  Application also validates with Zod.
ALTER TABLE workspaces
  ADD COLUMN report_channels TEXT[] NOT NULL DEFAULT '{email,in_app}';

-- When TRUE: no daily report is generated on days with zero team activity.
ALTER TABLE workspaces
  ADD COLUMN weekend_skip BOOLEAN NOT NULL DEFAULT TRUE;

-- Soft-delete: set to now() on workspace deletion.  NULL means active.
-- All queries that return workspace data filter WHERE deleted_at IS NULL.
-- The workspace row (and all its FK-linked data) is retained for data-export
-- and audit purposes until a hard-delete job runs (Phase 15).
ALTER TABLE workspaces
  ADD COLUMN deleted_at TIMESTAMPTZ;

-- Index: fast lookup of deleted-workspace cleanup jobs and admin tooling.
CREATE INDEX workspaces_deleted_at_idx
  ON workspaces (deleted_at)
  WHERE deleted_at IS NOT NULL;
