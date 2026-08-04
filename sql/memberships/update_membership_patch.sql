-- update_membership_patch.sql
-- Module 11.2: PATCH /memberships/:id — update role and/or admin_notes.
--
-- Caller passes the merged values (service computes prior + new).
-- Only operates on non-removed memberships.
-- Returns the updated row for the audit log and response.
--
-- Parameters:
--   $1  membership_id  UUID
--   $2  workspace_id   UUID  (scope guard)
--   $3  new_role       TEXT  ('admin' | 'manager' | 'developer')
--   $4  new_notes      TEXT | NULL

UPDATE memberships
SET
  role        = $3::text,
  admin_notes = $4::text,
  updated_at  = now()
WHERE  id           = $1::uuid
  AND  workspace_id = $2::uuid
  AND  status       != 'removed'
RETURNING
  id           AS membership_id,
  workspace_id,
  user_id,
  role,
  status,
  admin_notes,
  updated_at;
