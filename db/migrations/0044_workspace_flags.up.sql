-- =============================================================================
-- 0044_workspace_flags.up.sql
-- Module 11 (PRD §11.1) + Module 7.6 (PRD §7.6) — Workspace Feature Flags
--
-- Adds:
--   workspace_flags — one row per workspace for workspace-level boolean toggles.
--
-- leaderboard_enabled: PRD §7.6 / Rules §4.10.2. When FALSE the leaderboard
--   endpoint returns 404 FEATURE_DISABLED. Defaults to TRUE so existing
--   workspaces keep the leaderboard active.
--
-- developer_card_enabled: PRD §5.3. When FALSE the developer daily card is
--   suppressed from report generation.
--
-- Expand phase only — no column removal. Existing workspaces get the default
-- row inserted via the backfill below (idempotent ON CONFLICT DO NOTHING).
--
-- Down: 0044_workspace_flags.down.sql
-- =============================================================================

CREATE TABLE workspace_flags (
  workspace_id             UUID        PRIMARY KEY
                           REFERENCES workspaces(id) ON DELETE CASCADE,
  leaderboard_enabled      BOOLEAN     NOT NULL DEFAULT TRUE,
  developer_card_enabled   BOOLEAN     NOT NULL DEFAULT TRUE,
  updated_at               TIMESTAMPTZ NOT NULL DEFAULT now()
);

COMMENT ON TABLE workspace_flags IS
  'Workspace-level boolean feature toggles (PRD §7.6, §5.3, §11.1).';

COMMENT ON COLUMN workspace_flags.leaderboard_enabled IS
  'PRD §7.6: when FALSE, GET /dashboard/leaderboard returns 404 FEATURE_DISABLED.';

COMMENT ON COLUMN workspace_flags.developer_card_enabled IS
  'PRD §5.3: when FALSE the developer daily card is omitted from report generation.';

-- Backfill: insert default rows for all existing workspaces. Idempotent.
-- New workspaces must insert their own row on workspace creation.
INSERT INTO workspace_flags (workspace_id)
SELECT id FROM workspaces
ON CONFLICT (workspace_id) DO NOTHING;
