-- update_goal_progress.sql
-- Upserts the progress JSONB on a goal and optionally transitions to 'completed'.
-- Called by the goal_progress worker.  Idempotent: running twice for the same
-- day produces the same values (worker passes computed current_value + percent).
--
-- $1  id                UUID
-- $2  progress          JSONB   { current_value, percent_complete, on_track }
-- $3  new_status        TEXT    ('active' | 'completed')
-- $4  completed_at      TIMESTAMPTZ | NULL  (set when new_status='completed')
-- $5  encouragement_at  TIMESTAMPTZ | NULL  (set when encouragement was sent)

UPDATE personal_goals
SET
  progress              = $2::jsonb,
  status                = $3::text,
  completed_at          = $4,
  encouragement_sent_at = COALESCE($5, encouragement_sent_at),
  updated_at            = now()
WHERE  id = $1::uuid
RETURNING id, status, progress, completed_at, encouragement_sent_at;
