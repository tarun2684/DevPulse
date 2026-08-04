/* @name InsertAuditEvent */
-- Appends one immutable audit log entry.
-- MUST be called inside the same database transaction as the action being
-- recorded (Rules §4.7.1, §13.8).  A failed audit write rolls back the action.
--
-- Parameters:
--   $1  workspace_id   UUID | NULL   (NULL for pre-workspace events)
--   $2  actor_user_id  UUID | NULL   (NULL for system-triggered actions)
--   $3  action_type    TEXT          (e.g. 'consent.updated', 'invitation.created')
--   $4  target_type    TEXT | NULL   (e.g. 'membership', 'invitation')
--   $5  target_id      TEXT | NULL   (UUID as text)
--   $6  prior_state    JSONB | NULL  (entity snapshot before action)
--   $7  new_state      JSONB | NULL  (entity snapshot after action)
--   $8  metadata       JSONB         (extra context; pass '{}' if none)
INSERT INTO audit_log (
  workspace_id,
  actor_user_id,
  action_type,
  target_type,
  target_id,
  prior_state,
  new_state,
  metadata
)
VALUES (
  $1::uuid,
  $2::uuid,
  $3::text,
  $4::text,
  $5::text,
  $6::jsonb,
  $7::jsonb,
  $8::jsonb
)
RETURNING id, created_at;
