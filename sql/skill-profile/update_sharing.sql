-- Module 9.6: Update shared_with_manager flag for a developer's skill profile.
-- Returns the updated row, or NULL if no profile exists yet (worker hasn't run).
-- $1 membership_id      UUID
-- $2 shared_with_manager BOOLEAN
UPDATE skill_profiles
SET    shared_with_manager = $2,
       updated_at          = now()
WHERE  membership_id = $1
RETURNING
  membership_id,
  shared_with_manager,
  updated_at;
