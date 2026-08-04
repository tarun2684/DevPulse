-- update_goal.sql
-- Updates target and/or period dates on an active goal.
-- Kind is immutable — never updated here.
-- Only works on status='active' goals (service enforces this before calling).
--
-- $1  id             UUID
-- $2  membership_id  UUID   (ownership check)
-- $3  target         JSONB  (new target)
-- $4  period_start   DATE   (new period_start, may be same as current)
-- $5  period_end     DATE   (new period_end)

UPDATE personal_goals
SET
  target       = $3::jsonb,
  period_start = $4::date,
  period_end   = $5::date,
  updated_at   = now()
WHERE  id            = $1::uuid
  AND  membership_id = $2::uuid
  AND  status        = 'active'
RETURNING
  id, membership_id, kind, target, period_type,
  period_start::text AS period_start,
  period_end::text   AS period_end,
  progress, status, completed_at, encouragement_sent_at,
  created_at, updated_at;
