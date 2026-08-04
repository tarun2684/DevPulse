-- Worker claims the job: pending -> running.
-- Only transitions from 'pending' to prevent double-claiming.
UPDATE export_jobs
SET status = 'running'
WHERE id     = $1::uuid
  AND status = 'pending'
RETURNING id, status;
