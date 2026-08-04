-- abandon_goal.sql
-- Soft-deletes a goal by setting status='abandoned'.
-- Only works on active goals (completed goals cannot be abandoned).
-- Returns the updated row so the caller can confirm.
--
-- $1  id             UUID
-- $2  membership_id  UUID  (ownership check)

UPDATE personal_goals
SET
  status     = 'abandoned',
  updated_at = now()
WHERE  id            = $1::uuid
  AND  membership_id = $2::uuid
  AND  status        = 'active'
RETURNING id, status, updated_at;
