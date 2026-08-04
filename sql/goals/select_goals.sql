-- select_goals.sql
-- Lists goals for a membership with optional filters.
-- Ordered by period_start DESC, created_at DESC.
--
-- $1  membership_id   UUID
-- $2  kind            TEXT | NULL  (NULL = all kinds)
-- $3  status          TEXT | NULL  (NULL = all statuses)
-- $4  period_start    DATE | NULL  (NULL = no filter; exact match on period_start)
-- $5  limit           INT
-- $6  offset          INT

SELECT
  id, membership_id, kind, target, period_type,
  period_start::text AS period_start,
  period_end::text   AS period_end,
  progress, status, completed_at, encouragement_sent_at,
  created_at, updated_at
FROM   personal_goals
WHERE  membership_id = $1::uuid
  AND  ($2::text  IS NULL OR kind         = $2::text)
  AND  ($3::text  IS NULL OR status       = $3::text)
  AND  ($4::date  IS NULL OR period_start = $4::date)
ORDER  BY period_start DESC, created_at DESC
LIMIT  $5
OFFSET $6;
