-- select_due_scheduled_exports.sql
-- Scheduler poll: returns active exports whose next_run_at is due.
-- Called every 5 minutes by the exports.scheduled.run BullMQ worker.
-- LIMIT 50 caps the batch per tick; remaining rows are picked up on the next tick.
-- FOR UPDATE SKIP LOCKED prevents multiple worker instances from double-processing
-- the same row when running with horizontal scaling.
-- $1  now  timestamptz  (injected so the query is testable with a fixed clock)
SELECT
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
  updated_at
FROM scheduled_exports
WHERE active      = TRUE
  AND next_run_at <= $1::timestamptz
ORDER BY next_run_at ASC
LIMIT 50
FOR UPDATE SKIP LOCKED;
