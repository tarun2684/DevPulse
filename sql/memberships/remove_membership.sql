/* @name RemoveMembership */
-- Soft-removes a member by setting status = 'removed'.
-- All historical data (commits, metrics, consent state) is retained.
-- The audit trail in audit_log records who removed the member and when.
-- Last-admin protection is enforced in the application layer BEFORE this
-- query (using count_admin_members.sql).
-- Called inside a transaction alongside the audit_log write.
--
-- Parameters:
--   $1  membership_id  UUID
--   $2  workspace_id   UUID  (scope guard)
UPDATE memberships
SET
  status     = 'removed',
  updated_at = now()
WHERE id           = $1::uuid
  AND workspace_id = $2::uuid
  AND status       = 'active'
RETURNING
  id,
  workspace_id,
  user_id,
  role,
  status,
  updated_at;
