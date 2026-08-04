/* @name CountAdminMembers */
-- Returns the number of active admins in a workspace.
-- Used for last-admin protection before a role change or member removal:
-- if this count == 1 and the target is the last admin, the operation is
-- blocked with LAST_ADMIN_PROTECTION.
--
-- Parameters:
--   $1  workspace_id  UUID
SELECT COUNT(*)::integer AS admin_count
FROM memberships
WHERE workspace_id = $1::uuid
  AND role         = 'admin'
  AND status       = 'active';
