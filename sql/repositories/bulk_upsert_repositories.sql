/* @name BulkUpsertRepositories */
-- Inserts or updates a batch of repositories from a platform API sync.
-- Uses unnest() to receive parallel arrays — one element per repo — in a
-- single statement rather than N round-trips (Rules §10.2 — no N+1).
--
-- CRITICAL: `monitored` is NOT in the SET clause.  The admin's monitoring
-- selection is preserved across platform syncs; only platform-supplied
-- metadata (name, description, archived, etc.) is refreshed.
--
-- Parameters:
--   $1   workspace_id      UUID
--   $2   integration_id    UUID
--   $3   platform          TEXT
--   $4   external_ids      TEXT[]
--   $5   names             TEXT[]    ("owner/repo")
--   $6   descriptions      TEXT[]
--   $7   default_branches  TEXT[]
--   $8   html_urls         TEXT[]
--   $9   is_archived       BOOLEAN[]
--   $10  is_fork           BOOLEAN[]
--   $11  is_private        BOOLEAN[]
INSERT INTO repositories (
  workspace_id,
  integration_id,
  platform,
  external_id,
  name,
  description,
  default_branch,
  html_url,
  is_archived,
  is_fork,
  is_private,
  last_sync_at,
  updated_at
)
SELECT
  $1::uuid,
  $2::uuid,
  $3::text,
  unnest($4::text[]),
  unnest($5::text[]),
  unnest($6::text[]),
  unnest($7::text[]),
  unnest($8::text[]),
  unnest($9::boolean[]),
  unnest($10::boolean[]),
  unnest($11::boolean[]),
  now(),
  now()
ON CONFLICT (integration_id, external_id) DO UPDATE
  SET name           = EXCLUDED.name,
      description    = EXCLUDED.description,
      default_branch = EXCLUDED.default_branch,
      html_url       = EXCLUDED.html_url,
      is_archived    = EXCLUDED.is_archived,
      is_fork        = EXCLUDED.is_fork,
      is_private     = EXCLUDED.is_private,
      last_sync_at   = now(),
      updated_at     = now()
  -- monitored is intentionally NOT in the SET clause (admin-controlled only)
RETURNING
  id,
  workspace_id,
  integration_id,
  platform,
  external_id,
  name,
  description,
  default_branch,
  html_url,
  is_archived,
  is_fork,
  is_private,
  monitored,
  unmonitored_at,
  last_sync_at,
  health,
  created_at,
  updated_at;
