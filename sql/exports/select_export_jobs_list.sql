-- Cursor-paginated export job list for a workspace.
-- $1  workspace_id        UUID
-- $2  requester_filter    UUID | NULL  — non-admin: filter to own jobs
-- $3  kind_filter         TEXT | NULL
-- $4  status_filter       TEXT | NULL
-- $5  cursor_created_at   TIMESTAMPTZ | NULL  — from previous page
-- $6  cursor_id           UUID | NULL          — tie-breaker for same timestamp
-- $7  page_size           INT  (max 100)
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
WHERE workspace_id = $1::uuid
  AND ($2::uuid IS NULL OR requested_by_user_id = $2::uuid)
  AND ($3::text IS NULL OR kind   = $3::text)
  AND ($4::text IS NULL OR status = $4::text)
  AND (
    $5::timestamptz IS NULL
    OR (created_at, id) < ($5::timestamptz, $6::uuid)
  )
ORDER BY created_at DESC, id DESC
LIMIT $7::int;
