-- Cursor-paginated list of snapshots for a workspace, newest first.
-- Does NOT return rendered_payload or token_hash (management list — metadata only).
--
-- $1  workspace_id      UUID
-- $2  cursor_created_at TIMESTAMPTZ  (NULL = first page)
-- $3  cursor_id         UUID         (NULL = first page; tie-breaker)
-- $4  page_size         INTEGER      (capped at 100 in service layer)

SELECT
  id,
  workspace_id,
  created_by_user_id,
  view_kind,
  scope,
  created_at,
  expires_at,
  extended_count,
  revoked_at,
  view_count,
  last_viewed_at
FROM shareable_snapshots
WHERE workspace_id = $1::uuid
  AND (
    $2::timestamptz IS NULL
    OR (created_at, id) < ($2::timestamptz, $3::uuid)
  )
ORDER BY created_at DESC, id DESC
LIMIT $4::integer;
