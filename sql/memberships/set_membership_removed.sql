-- set_membership_removed.sql
-- Module 11.2: DELETE /memberships/:id — soft-delete a membership.
--
-- Sets status='removed' and records removed_at.
-- Only operates on active memberships (status = 'active').
-- Returns the updated row for the audit log.
--
-- Parameters:
--   $1  membership_id  UUID
--   $2  workspace_id   UUID  (scope guard)

UPDATE memberships
SET
  status     = 'removed',
  removed_at = now(),
  updated_at = now()
WHERE  id           = $1::uuid
  AND  workspace_id = $2::uuid
  AND  status       = 'active'
RETURNING
  id           AS membership_id,
  workspace_id,
  user_id,
  role,
  status,
  removed_at,
  updated_at;
