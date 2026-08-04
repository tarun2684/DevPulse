/* @name UpdateMembershipRole */
-- Changes the role of a membership.
-- Only updates active members (status != 'removed').
-- Last-admin protection is enforced in the application layer BEFORE this
-- query is called (using count_admin_members.sql).
-- Called inside a transaction alongside the audit_log write.
--
-- Parameters:
--   $1  membership_id  UUID
--   $2  workspace_id   UUID  (scope guard)
--   $3  role           TEXT  ('admin' | 'manager' | 'developer')
UPDATE memberships
SET
  role       = $3::text,
  updated_at = now()
WHERE id           = $1::uuid
  AND workspace_id = $2::uuid
  AND status       != 'removed'
RETURNING
  id,
  workspace_id,
  user_id,
  role,
  status,
  invited_by,
  created_at,
  updated_at;
