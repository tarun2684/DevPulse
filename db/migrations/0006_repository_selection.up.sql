-- =============================================================================
-- 0006_repository_selection.up.sql
-- PRD Module 1.5 — Repository Selection
--
-- Adds:
--   repositories  — one row per Git repository known to the workspace.
--                   Synced from the platform API; admin selects which are
--                   monitored.  The `monitored` column is always admin-
--                   controlled and is NEVER overwritten by platform syncs.
--
--   bot_accounts  — identifiers (git usernames / emails) that the admin
--                   flags as automated/bot accounts.  The ingestion layer
--                   (Module 2.4) filters commits from these identifiers before
--                   computing developer metrics.
--
-- Tables deferred to later modules:
--   project_repos   — Module 1.7 (requires projects table)
--   git_identities  — Module 1.6
--   webhooks        — Module 2.1
--   webhook_failures — Module 2.1
--
-- Depends on: 0005_git_integrations.up.sql (integrations table)
-- Down: 0006_repository_selection.down.sql
-- =============================================================================

-- =============================================================================
-- REPOSITORIES
-- One row per repository known to the workspace.  Rows are created/updated
-- during a platform sync (POST …/repositories/sync).  Deleting a repo from
-- the platform does NOT delete this row — historical data (commits, metrics)
-- is retained.
--
-- `monitored`:
--   false (default) — repo is known but not tracked; webhooks not registered.
--   true  — repo is actively tracked; webhook registered in Phase 3 (2.1).
--   CRITICAL: this column is intentionally excluded from ON CONFLICT DO UPDATE
--   in the bulk sync upsert so that the admin's selection is never overridden
--   by a platform sync.
--
-- `unmonitored_at`:
--   When the admin turns off monitoring, this records when.  The row is kept
--   so historical data (already ingested commits) is not lost.
--
-- `health`:
--   Reflects webhook delivery health (updated in Phase 3).
--   'healthy'  — webhooks delivering normally.
--   'degraded' — some recent failures but recovering.
--   'failed'   — no successful deliveries; ingestion falling back to polling.
-- =============================================================================
CREATE TABLE repositories (
  id              UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id    UUID        NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  integration_id  UUID        NOT NULL REFERENCES integrations(id) ON DELETE CASCADE,
  platform        TEXT        NOT NULL CHECK (platform IN ('github', 'gitlab')),
  -- Numeric or string external ID from the platform (used for dedup on sync)
  external_id     TEXT        NOT NULL,
  -- "owner/repo" (GitHub) or "group/project" (GitLab)
  name            TEXT        NOT NULL,
  description     TEXT,
  default_branch  TEXT,
  -- Direct link to the repo on the platform
  html_url        TEXT,
  -- Repository attributes from the platform
  is_archived     BOOLEAN     NOT NULL DEFAULT FALSE,
  is_fork         BOOLEAN     NOT NULL DEFAULT FALSE,
  is_private      BOOLEAN     NOT NULL DEFAULT FALSE,
  -- Monitoring state — admin-controlled only (never overwritten by sync)
  monitored       BOOLEAN     NOT NULL DEFAULT FALSE,
  -- When monitoring was last disabled (for history / "remove without data loss")
  unmonitored_at  TIMESTAMPTZ,
  -- When this row was last refreshed from the platform API
  last_sync_at    TIMESTAMPTZ,
  -- Webhook delivery health (updated by Phase 3 webhook machinery)
  health          TEXT        NOT NULL DEFAULT 'healthy'
                  CHECK (health IN ('healthy', 'degraded', 'failed')),
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Unique per platform account per repo
CREATE UNIQUE INDEX repositories_integration_external_uidx
  ON repositories (integration_id, external_id);

CREATE INDEX repositories_workspace_id_idx
  ON repositories (workspace_id);

-- Fast lookup for monitored repos (used by ingestion pipeline)
CREATE INDEX repositories_workspace_monitored_idx
  ON repositories (workspace_id)
  WHERE monitored = TRUE;

CREATE INDEX repositories_platform_idx
  ON repositories (workspace_id, platform);

-- =============================================================================
-- BOT ACCOUNTS
-- Git usernames or email addresses that the admin marks as automated accounts
-- (CI bots, dependency update bots, code generators, etc.).
-- The ingestion layer (Module 2.4, Phase 4) checks this list and drops events
-- attributed to these identifiers before computing developer metrics.
--
-- `identifier`: either a Git username (e.g. 'dependabot[bot]', 'renovate-bot')
--               or a commit email (e.g. 'bot@ci.company.com').
--               Comparison is case-insensitive in application logic.
-- =============================================================================
CREATE TABLE bot_accounts (
  id            UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id  UUID        NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  -- Username or email; stored as-is; application compares case-insensitively
  identifier    TEXT        NOT NULL,
  -- Optional human note explaining why this account is flagged
  note          TEXT,
  -- Who added this bot account flag
  created_by    UUID        NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- One bot account entry per identifier per workspace (case-sensitive storage,
-- application enforces case-insensitive uniqueness)
CREATE UNIQUE INDEX bot_accounts_workspace_identifier_uidx
  ON bot_accounts (workspace_id, LOWER(identifier));

CREATE INDEX bot_accounts_workspace_id_idx
  ON bot_accounts (workspace_id);
