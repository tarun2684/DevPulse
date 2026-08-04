-- update_scheduled_export_run_result.sql
-- Records the outcome of a scheduler tick for one row and advances next_run_at.
-- Called by the worker after each run attempt (success or failure).
-- $1  id              uuid
-- $2  last_run_at     timestamptz  (= now() at time of run)
-- $3  last_run_status text         ('success' | 'failed')
-- $4  next_run_at     timestamptz  (computed by service: next Monday / 1st of month)
UPDATE scheduled_exports
SET
  last_run_at     = $2::timestamptz,
  last_run_status = $3::text,
  next_run_at     = $4::timestamptz,
  updated_at      = now()
WHERE id = $1::uuid
RETURNING id, next_run_at, last_run_status;
