-- Public lookup — find a snapshot by its token_hash.
-- Returns full row so the caller can check revoked_at + expires_at.
-- $1  token_hash  TEXT (SHA-256 hex of the raw access token)

SELECT
  id,
  workspace_id,
  created_by_user_id,
  view_kind,
  scope,
  rendered_payload,
  token_hash,
  created_at,
  expires_at,
  extended_count,
  revoked_at,
  view_count,
  last_viewed_at
FROM shareable_snapshots
WHERE token_hash = $1::text;
