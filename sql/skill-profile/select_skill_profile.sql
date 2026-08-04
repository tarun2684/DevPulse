-- Module 9.6: Get the skill profile for a developer (developer-self view).
-- Returns full profile including history.
-- $1 membership_id UUID
SELECT
  sp.membership_id,
  sp.workspace_id,
  sp.dimensions,
  sp.history,
  sp.shared_with_manager,
  sp.computed_at,
  sp.created_at,
  sp.updated_at
FROM skill_profiles sp
WHERE sp.membership_id = $1;
