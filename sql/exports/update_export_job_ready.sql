-- Worker marks job complete: running -> ready.
-- $1  id                UUID
-- $2  artifact_url      TEXT  — object storage path / signed-URL base
-- $3  artifact_size_bytes BIGINT
-- $4  completed_at      TIMESTAMPTZ
UPDATE export_jobs
SET
  status               = 'ready',
  artifact_url         = $2::text,
  artifact_size_bytes  = $3::bigint,
  completed_at         = $4::timestamptz
WHERE id     = $1::uuid
  AND status = 'running'
RETURNING
  id,
  workspace_id,
  requested_by_user_id,
  kind,
  status,
  artifact_url,
  artifact_size_bytes,
  expires_at,
  completed_at;
