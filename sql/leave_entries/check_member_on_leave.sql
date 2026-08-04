/* @name CheckMemberOnLeave */
-- Returns true when the member has a leave entry whose date range covers
-- the given date.
-- Used by the anomaly detection worker (Phase 9) and the inactivity detection
-- engine to suppress "inactive" flags for members on leave.
--
-- The caller MUST pass the workspace local date (not UTC) derived by converting
-- the event timestamp using the workspace's IANA timezone (Rules §12.9).
--
-- Parameters:
--   $1  membership_id  UUID
--   $2  date           DATE   (workspace local date, YYYY-MM-DD)
SELECT EXISTS (
  SELECT 1
  FROM leave_entries
  WHERE membership_id = $1::uuid
    AND $2::date BETWEEN start_date AND end_date
) AS is_on_leave;
