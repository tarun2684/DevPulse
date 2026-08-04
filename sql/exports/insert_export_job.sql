-- Insert a new export job row. expires_at is supplied by the caller
-- as created_at + 7 days so the service layer controls the retention window.
INSERT INTO export_jobs (
  workspace_id,
  requested_by_user_id,
  kind,
  scope,
  status,
  expires_at
)
VALUES (
  $1::uuid,
  $2::uuid,
  $3::text,
  $4::jsonb,
  'pending',
  $5::timestamptz
)
RETURNING
  id,
  workspace_id,
  requested_by_user_id,
  kind,
  scope,
  status,
  artifact_url,
  artifact_size_bytes,
  error,
  expires_at,
  created_at,
  completed_at;
