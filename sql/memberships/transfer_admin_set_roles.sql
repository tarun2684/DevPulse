-- transfer_admin_set_roles.sql
-- Module 11.2: POST /workspaces/:id/transfer-admin
-- Updates both the current admin and the target member in one statement using
-- a CASE expression so the transaction is atomic.
--
-- Called ONLY after the service has already verified:
--   1) current admin membership exists and role='admin'
--   2) target membership exists in the same workspace, role != 'admin'
--   3) password re-verification passed
--
-- Parameters:
--   $1  workspace_id       UUID
--   $2  current_admin_id   UUID  (membership_id of the current admin)
--   $3  new_admin_id       UUID  (membership_id of the target member)
--   $4  new_current_role   TEXT  ('manager' | 'developer')

UPDATE memberships
SET
  role       = CASE
                 WHEN id = $2::uuid THEN $4::text
                 WHEN id = $3::uuid THEN 'admin'
               END,
  updated_at = now()
WHERE  workspace_id = $1::uuid
  AND  id           = ANY(ARRAY[$2::uuid, $3::uuid])
  AND  status       = 'active'
RETURNING id AS membership_id, role, updated_at;
