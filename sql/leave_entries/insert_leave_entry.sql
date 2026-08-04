/* @name InsertLeaveEntry */
-- Records a leave period for a workspace member.
-- Both admins and the developer themselves may log leave; logged_by records who.
-- The CHECK constraint (end_date >= start_date) enforces valid date ranges at DB.
-- Called inside a transaction alongside the audit_log write.
--
-- Parameters:
--   $1  membership_id  UUID
--   $2  workspace_id   UUID
--   $3  start_date     DATE   (YYYY-MM-DD; interpreted in workspace timezone)
--   $4  end_date       DATE
--   $5  reason         TEXT | NULL
--   $6  logged_by      UUID   (actor's user ID)
INSERT INTO leave_entries (membership_id, workspace_id, start_date, end_date, reason, logged_by)
VALUES ($1::uuid, $2::uuid, $3::date, $4::date, $5::text, $6::uuid)
RETURNING id, membership_id, workspace_id, start_date, end_date, reason, logged_by, created_at;
