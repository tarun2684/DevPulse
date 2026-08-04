-- insert_goal.sql
-- Creates a new personal goal.
-- ON CONFLICT on the dedup unique index (membership_id, period_start, kind)
-- WHERE status IN ('active','completed') — returns null on conflict so the
-- service can surface GOAL_DUPLICATE without a DB exception.
--
-- $1  membership_id   UUID
-- $2  kind            TEXT
-- $3  target          JSONB
-- $4  period_type     TEXT  ('weekly' | 'monthly')
-- $5  period_start    DATE
-- $6  period_end      DATE

INSERT INTO personal_goals (
  membership_id, kind, target, period_type, period_start, period_end
)
VALUES ($1::uuid, $2::text, $3::jsonb, $4::text, $5::date, $6::date)
ON CONFLICT DO NOTHING
RETURNING
  id, membership_id, kind, target, period_type,
  period_start::text AS period_start,
  period_end::text   AS period_end,
  progress, status, completed_at, encouragement_sent_at,
  created_at, updated_at;
