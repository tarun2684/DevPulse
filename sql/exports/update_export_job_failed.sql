-- Worker marks job failed (terminal): running -> failed.
-- $1  id            UUID
-- $2  error         TEXT  — user-safe error summary (no stack traces, no secrets)
-- $3  completed_at  TIMESTAMPTZ
UPDATE export_jobs
SET
  status       = 'failed',
  error        = $2::text,
  completed_at = $3::timestamptz
WHERE id     = $1::uuid
  AND status = 'running'
RETURNING
  id,
  workspace_id,
  requested_by_user_id,
  kind,
  status,
  error,
  completed_at;
