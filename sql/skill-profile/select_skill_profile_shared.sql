-- Module 9.6: Get skill profile for manager/admin view.
-- Returns ONLY if shared_with_manager = TRUE.
-- Returns NULL (no rows) when not shared — caller throws 404, never 403.
-- History is excluded from the manager view (PRD §9.6: summary metrics only).
-- $1 membership_id UUID
-- $2 workspace_id  UUID
SELECT
  sp.membership_id,
  sp.workspace_id,
  sp.dimensions,
  sp.shared_with_manager,
  sp.computed_at
FROM skill_profiles sp
WHERE sp.membership_id     = $1
  AND sp.workspace_id      = $2
  AND sp.shared_with_manager = TRUE;
