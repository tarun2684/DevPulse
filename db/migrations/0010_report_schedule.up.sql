-- =============================================================================
-- 0010_report_schedule.up.sql
-- PRD Module 1.9 — Report Schedule Configuration
--
-- Workspace-level report schedule settings (daily_report_time, working_days,
-- weekly_digest_day, report_channels, weekend_skip) were already added to the
-- workspaces table in migration 0003.  This migration adds the two tables that
-- couldn't exist earlier because they depend on workspace data:
--
--   holiday_calendar  — workspace-specific non-working dates with optional labels.
--                       Used by the report engine (Module 5) and anomaly detection
--                       (Module 8) to suppress reports and inactivity flags.
--
--   leave_entries     — per-member leave periods logged by an admin or by the
--                       developer themselves.  Inactivity flags are suppressed for
--                       members whose leave overlaps with the check date.
--
-- Timezone contract (Rules §12.9 — never hardcode UTC offsets):
--   date / start_date / end_date are stored as DATE (no timezone).
--   All comparisons use the workspace's IANA timezone, resolved at runtime
--   via luxon.  The report engine converts the UTC trigger time to workspace
--   local date before checking against these tables.
--
-- Depends on: 0001_core_platform.up.sql (memberships, users)
--             0002_workspace_consent.up.sql (workspaces)
-- Down: 0010_report_schedule.down.sql
-- =============================================================================

-- =============================================================================
-- HOLIDAY CALENDAR
-- One row per non-working date declared by the admin.
-- Examples: public holidays, company-wide shutdowns.
--
-- date:      Calendar date with no time component.  Must be unique per workspace
--            so the same day cannot be entered twice.
-- reason:    Optional human label, e.g. "Diwali", "Company offsite", "Bank holiday".
-- created_by: Audit trail — which admin declared the holiday.
-- =============================================================================
CREATE TABLE holiday_calendar (
  id            UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id  UUID        NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  date          DATE        NOT NULL,
  reason        TEXT,
  created_by    UUID        NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- One entry per date per workspace — prevents duplicate declarations.
CREATE UNIQUE INDEX holiday_calendar_workspace_date_uidx
  ON holiday_calendar (workspace_id, date);

-- Date-range scan: used by report engine to find all holidays in a month.
CREATE INDEX holiday_calendar_workspace_date_idx
  ON holiday_calendar (workspace_id, date);

-- =============================================================================
-- LEAVE ENTRIES
-- Per-member leave periods.  Both admins and the developer themselves may
-- create entries (PRD open item resolved: both can log; logged_by records who).
--
-- workspace_id is denormalised here (accessible via membership_id →
-- memberships.workspace_id) to support fast workspace-level queries such as
-- "list all leave for this workspace in May" without an extra join.
--
-- start_date / end_date are stored as plain DATE values (no timezone).
-- The anomaly detection worker converts the UTC event timestamp to workspace
-- local date before comparing with these ranges.
--
-- CHECK: end_date >= start_date — prevents inverted ranges at the DB level.
-- =============================================================================
CREATE TABLE leave_entries (
  id            UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  membership_id UUID        NOT NULL REFERENCES memberships(id) ON DELETE CASCADE,
  workspace_id  UUID        NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  start_date    DATE        NOT NULL,
  end_date      DATE        NOT NULL,
  reason        TEXT,
  logged_by     UUID        NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT leave_entries_dates_check CHECK (end_date >= start_date)
);

-- Fast per-member lookup (developer viewing their own leave / anomaly check).
CREATE INDEX leave_entries_membership_dates_idx
  ON leave_entries (membership_id, start_date, end_date);

-- Fast workspace-level lookup (admin listing all leave / report engine).
CREATE INDEX leave_entries_workspace_dates_idx
  ON leave_entries (workspace_id, start_date, end_date);
