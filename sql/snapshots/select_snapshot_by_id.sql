-- Fetch a snapshot by id scoped to a workspace (management endpoints).
-- Does NOT expose rendered_payload — callers that need it use select_snapshot_by_token_hash.
-- $1  id            UUID
-- $2  workspace_id  UUID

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
WHERE id           = $1::uuid
  AND workspace_id = $2::uuid;
