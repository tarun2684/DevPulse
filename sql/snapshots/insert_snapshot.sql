-- Insert a new shareable snapshot row.
-- $1  workspace_id
-- $2  created_by_user_id  (nullable UUID)
-- $3  view_kind           ('team' | 'project' | 'individual')
-- $4  scope               JSONB
-- $5  rendered_payload    JSONB  (frozen, consent-projected at creation)
-- $6  token_hash          TEXT   (SHA-256 hex of the raw access token)
-- $7  expires_at          TIMESTAMPTZ

INSERT INTO shareable_snapshots (
  workspace_id,
  created_by_user_id,
  view_kind,
  scope,
  rendered_payload,
  token_hash,
  expires_at
) VALUES (
  $1::uuid,
  $2::uuid,
  $3::text,
  $4::jsonb,
  $5::jsonb,
  $6::text,
  $7::timestamptz
)
RETURNING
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
  last_viewed_at;
