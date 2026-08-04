-- upsert_workspace_flags.sql
-- PATCH /workspaces/:id/flags — upserts the workspace_flags row.
--
-- Parameters:
--   $1  workspace_id           UUID
--   $2  leaderboard_enabled    BOOLEAN
--   $3  developer_card_enabled BOOLEAN
--   $4  pseudonymise_names     BOOLEAN
--
-- Called after the service has merged current values with patched values,
-- so all three columns are always provided (no NULL passthrough here).
--
-- Rules §5.2.5 — uses INSERT ... ON CONFLICT for race-safe upsert.

INSERT INTO workspace_flags (
  workspace_id,
  leaderboard_enabled,
  developer_card_enabled,
  pseudonymise_names,
  updated_at
)
VALUES ($1::uuid, $2::boolean, $3::boolean, $4::boolean, now())
ON CONFLICT (workspace_id) DO UPDATE
  SET leaderboard_enabled    = EXCLUDED.leaderboard_enabled,
      developer_card_enabled = EXCLUDED.developer_card_enabled,
      pseudonymise_names     = EXCLUDED.pseudonymise_names,
      updated_at             = now()
RETURNING
  workspace_id,
  leaderboard_enabled,
  developer_card_enabled,
  pseudonymise_names,
  updated_at;
