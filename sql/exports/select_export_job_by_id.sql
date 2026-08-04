-- Fetch a single export job by id within a workspace.
-- workspace_id predicate enforces RBAC at the query level —
-- an admin can supply any workspace_id; a non-admin caller must use their own.
SELECT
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
  completed_at
FROM export_jobs
WHERE id           = $1::uuid
  AND workspace_id = $2::uuid;
