-- Cleanup worker marks a job expired after artifact deletion.
-- $1  id  UUID
UPDATE export_jobs
SET
  status       = 'expired',
  artifact_url = NULL
WHERE id = $1::uuid
  AND status IN ('ready', 'failed')
RETURNING id, status;
