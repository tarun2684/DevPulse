-- select_goal_by_id.sql
-- Fetches one goal, asserting membership ownership (prevents cross-member access).
--
-- $1  id             UUID
-- $2  membership_id  UUID

SELECT
  id, membership_id, kind, target, period_type,
  period_start::text AS period_start,
  period_end::text   AS period_end,
  progress, status, completed_at, encouragement_sent_at,
  created_at, updated_at
FROM   personal_goals
WHERE  id            = $1::uuid
  AND  membership_id = $2::uuid;
