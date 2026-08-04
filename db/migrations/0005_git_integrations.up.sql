-- =============================================================================
-- 0005_git_integrations.up.sql
-- PRD Module 1.4 — Git Platform Connection
--
-- Adds the tables needed to connect GitHub and GitLab to a workspace:
--
--   integrations   — one row per OAuth/PAT connection (GitHub org, GitLab group,
--                    or personal account).  Raw tokens are NEVER stored here;
--                    only a token_ref pointer into the secrets vault (Rules §11.1.5).
--
--   oauth_states   — ephemeral CSRF tokens for the OAuth flow.  Each row is
--                    single-use (consumed_at) and expires in 10 minutes.
--                    Cleaned up by a maintenance job.
--
-- Tables for later modules (0006+):
--   repositories, webhooks, project_repos, webhook_failures — Module 1.5, 2.1
--   git_identities                                          — Module 1.6
--
-- Depends on: 0002_workspace_consent.up.sql (workspaces, users tables)
-- Down: 0005_git_integrations.down.sql
-- =============================================================================

-- =============================================================================
-- INTEGRATIONS
-- Represents one OAuth or PAT connection from a workspace to a Git platform
-- account (GitHub org, GitHub personal, GitLab group, or GitLab personal).
--
-- A workspace may have multiple integrations — e.g. two GitHub orgs plus one
-- personal account — all simultaneously active.
--
-- token_ref:  vault path in the format
--             workspaces/{workspace_id}/integrations/{integration_id}
--             The secrets vault stores the raw OAuth access token or PAT at
--             this path.  The DB stores only the path reference so that secrets
--             management, rotation, and audit are handled by the vault, not by
--             the application database.  (Rules §11.1.5)
--
-- disconnected_at:  soft-delete marker.  Historical repository data is retained
--                   after disconnect (PRD §1.4 "disconnect without data loss").
--                   The unique index (below) allows a new connection to the same
--                   account after a disconnect.
-- =============================================================================
CREATE TABLE integrations (
  id                    UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id          UUID        NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  platform              TEXT        NOT NULL CHECK (platform IN ('github', 'gitlab')),
  scope                 TEXT        NOT NULL CHECK (scope IN ('org', 'group', 'personal')),

  -- Platform account identity
  external_account_id   TEXT        NOT NULL,   -- numeric or string ID from the platform
  external_account_name TEXT        NOT NULL,   -- org slug / group path / username
  external_account_url  TEXT,                   -- link to the account on the platform
  avatar_url            TEXT,                   -- platform avatar for display in UI

  -- Secrets vault reference — NEVER the raw token (Rules §11.1.5)
  token_ref             TEXT        NOT NULL,
  token_type            TEXT        NOT NULL DEFAULT 'oauth'
                        CHECK (token_type IN ('oauth', 'pat')),

  -- Health state machine
  -- connected        — token valid, API calls succeed
  -- token_expired    — token rejected by platform (401/403); admin must re-auth
  -- webhook_error    — webhooks failing but token still valid
  -- disconnected     — admin explicitly disconnected; data retained
  health                TEXT        NOT NULL DEFAULT 'connected'
                        CHECK (health IN (
                          'connected',
                          'token_expired',
                          'webhook_error',
                          'disconnected'
                        )),

  last_health_check_at  TIMESTAMPTZ,
  last_used_at          TIMESTAMPTZ,  -- last successful API call
  disconnected_at       TIMESTAMPTZ,  -- NULL = active; non-NULL = disconnected

  installed_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at            TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- One ACTIVE connection per platform account per workspace.
-- (Partial index excludes disconnected rows so a workspace can reconnect
-- to the same account after disconnecting without a unique-violation.)
CREATE UNIQUE INDEX integrations_workspace_platform_account_uidx
  ON integrations (workspace_id, platform, external_account_id)
  WHERE disconnected_at IS NULL;

CREATE INDEX integrations_workspace_id_idx
  ON integrations (workspace_id);

-- Fast lookup for the health-check maintenance job
CREATE INDEX integrations_health_stale_idx
  ON integrations (last_health_check_at NULLS FIRST)
  WHERE disconnected_at IS NULL;

-- =============================================================================
-- OAUTH STATES
-- Ephemeral CSRF tokens for GitHub and GitLab OAuth flows.
--
-- Lifecycle:
--   1. Admin initiates OAuth  → INSERT oauth_states row with state = random token
--   2. OAuth provider redirects to callback with state param
--   3. Callback validates state (not expired, not consumed), exchanges code
--   4. Row marked consumed_at = now()  — prevents replay attacks
--
-- A maintenance job purges rows where expires_at < now() OR
-- consumed_at < now() - interval '1 hour' to keep the table small.
-- =============================================================================
CREATE TABLE oauth_states (
  id             UUID        PRIMARY KEY DEFAULT gen_random_uuid(),

  -- The state token sent to the OAuth provider and echoed back in the callback.
  -- Cryptographically random; 32 bytes base64url = 43+ characters.
  state          TEXT        NOT NULL,

  workspace_id   UUID        NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  platform       TEXT        NOT NULL CHECK (platform IN ('github', 'gitlab')),
  scope          TEXT        NOT NULL CHECK (scope IN ('org', 'group', 'personal')),

  -- The user who initiated the OAuth flow (for audit trail).
  initiated_by   UUID        NOT NULL REFERENCES users(id) ON DELETE CASCADE,

  -- For the reconnect flow: existing integration to update on success.
  -- NULL = new connection; non-NULL = rotating token for existing integration.
  integration_id UUID        REFERENCES integrations(id) ON DELETE CASCADE,

  -- Frontend URL to redirect to after the OAuth callback completes.
  -- e.g. https://app.devpulse.io/settings/integrations
  redirect_to    TEXT,

  -- 10-minute TTL for the OAuth round-trip
  expires_at     TIMESTAMPTZ NOT NULL,

  -- Populated when the state is consumed. Prevents replay attacks.
  consumed_at    TIMESTAMPTZ,

  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Unique on active (not-yet-consumed) states only.
-- After consumption, the uniqueness constraint is lifted so the same state
-- string could theoretically appear in history (astronomically unlikely but
-- the partial index is correct by design).
CREATE UNIQUE INDEX oauth_states_state_active_uidx
  ON oauth_states (state)
  WHERE consumed_at IS NULL;

CREATE INDEX oauth_states_expires_at_idx
  ON oauth_states (expires_at);
