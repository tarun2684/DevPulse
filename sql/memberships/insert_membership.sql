/* @name InsertMembership */
-- Creates a membership row during invitation acceptance.
-- Called inside the acceptance transaction:
--   1. mark_invitation_accepted
--   2. insert_membership          ← this query
--   3. upsert_consent_state
--   4. insert_audit_event
--
-- Parameters:
--   $1  workspace_id  UUID
--   $2  user_id       UUID
--   $3  role          TEXT
--   $4  invited_by    UUID | NULL
INSERT INTO memberships (
  workspace_id,
  user_id,
  role,
  status,
  invited_by,
  updated_at
)
VALUES (
  $1::uuid,
  $2::uuid,
  $3::text,
  'active',
  $4::uuid,
  now()
)
ON CONFLICT (workspace_id, user_id) DO UPDATE
  SET role       = EXCLUDED.role,
      status     = 'active',
      updated_at = now()
RETURNING
  id,
  workspace_id,
  user_id,
  role,
  status,
  invited_by,
  created_at,
  updated_at;
