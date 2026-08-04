-- select_daily_count.sql
-- Reads the current kudos-sent count for a member on a workspace-local date.
-- Returns 0 (via COALESCE in the service) when no row exists yet.
-- Called BEFORE the transaction that inserts the kudos + upserts the counter.
--
-- $1  membership_id   UUID
-- $2  count_date      DATE

SELECT given_count
FROM   kudos_daily_counts
WHERE  membership_id = $1
  AND  count_date    = $2::date;
