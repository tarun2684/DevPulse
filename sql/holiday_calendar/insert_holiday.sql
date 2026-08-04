/* @name InsertHoliday */
-- Adds a non-working date to the workspace holiday calendar.
-- The UNIQUE index on (workspace_id, date) prevents duplicate declarations;
-- a Postgres 23505 error is caught and mapped to HOLIDAY_ALREADY_EXISTS.
-- Called inside a transaction alongside the audit_log write.
--
-- Parameters:
--   $1  workspace_id  UUID
--   $2  date          DATE   (YYYY-MM-DD; interpreted in workspace timezone)
--   $3  reason        TEXT | NULL
--   $4  created_by    UUID
INSERT INTO holiday_calendar (workspace_id, date, reason, created_by)
VALUES ($1::uuid, $2::date, $3::text, $4::uuid)
RETURNING id, workspace_id, date, reason, created_by, created_at;
