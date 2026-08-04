-- =============================================================================
-- 0010_report_schedule.down.sql
-- Reverses 0010_report_schedule.up.sql.
-- =============================================================================

DROP TABLE IF EXISTS leave_entries     CASCADE;
DROP TABLE IF EXISTS holiday_calendar  CASCADE;
