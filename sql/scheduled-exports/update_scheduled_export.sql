-- update_scheduled_export.sql
-- Applies a partial PATCH to a scheduled export row.
-- All mutable fields are passed; the service passes the existing value for
-- fields that are not being changed (COALESCE pattern in application layer).
-- $1  id              uuid
-- $2  workspace_id    uuid
-- $3  recipient_email text
-- $4  frequency       text
-- $5  kind            text
-- $6  scope           jsonb
-- $7  active          boolean
-- $8  next_run_at     timestamptz (recomputed by service when frequency changes)
UPDATE scheduled_exports
SET
  recipient_email = $3::text,
  frequency       = $4::text,
  kind            = $5::text,
  scope           = $6::jsonb,
  active          = $7::boolean,
  next_run_at     = $8::timestamptz,
  updated_at      = now()
WHERE id           = $1::uuid
  AND workspace_id = $2::uuid
RETURNING
  id,
  workspace_id,
  created_by_user_id,
  kind,
  recipient_email,
  frequency,
  scope,
  active,
  next_run_at,
  last_run_at,
  last_run_status,
  created_at,
  updated_at;
