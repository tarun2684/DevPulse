-- =============================================================================
-- 0016_sync_status.up.sql
-- PRD Module 2.4 — Sync Status
--
-- Tables added:
--
--   sync_errors            — append-only error log per repository.
--                            Covers all sync-related failures: polling errors,
--                            API call failures, rate-limit errors, and any
--                            non-webhook-specific failure during ingestion.
--                            (webhook_failures covers webhook-specific errors;
--                            this covers the broader sync + polling path.)
--
--   workspace_polling_config — one row per workspace; stores the background
--                            polling interval (15–60 min) that the fallback
--                            polling job uses. The BullMQ repeatable job key
--                            is stored here so it can be updated when the admin
--                            changes the interval.
--
-- Schema changes to existing tables:
--   repositories.last_sync_at  already exists (0006) — no change needed.
--   repositories.health        already exists (0006) — no change needed.
--   workspaces                 no change — polling config is a separate table
--                              so the workspace row doesn't grow unboundedly.
--
-- Design decisions:
--
--   sync_errors vs webhook_failures:
--     webhook_failures (0012) tracks webhook delivery/registration events —
--     platform-originated push. sync_errors tracks pull-side failures: the
--     polling job failing to fetch from the platform API, rate-limit backoffs
--     logged for admin visibility, and explicit manual resync failures.
--     Keeping them separate avoids conflating push and pull failure modes.
--
--   workspace_polling_config deduplication:
--     One row per workspace enforced by PK = workspace_id (not a surrogate).
--     The BullMQ repeatable job key stored here lets the sync service
--     remove+re-add the repeatable job when the interval changes without
--     orphaning old schedules.
--
--   Health state machine:
--     The `health` column on repositories is updated by the sync health
--     evaluator (run after each polling cycle and after each webhook delivery).
--     healthy  = webhook healthy AND last_sync within polling window
--     degraded = webhook degraded OR last_sync stale but still within threshold
--     failed   = last_sync absent for > 3× interval OR webhook failed
--
-- Depends on: 0006_repository_selection.up.sql, 0002_workspace_consent.up.sql
-- Down: 0016_sync_status.down.sql
-- =============================================================================

-- =============================================================================
-- SYNC_ERRORS
-- Append-only log of sync-path failures per repository.
-- Admin-visible in Integration Management > Sync Status section.
-- =============================================================================
CREATE TABLE sync_errors (
  id              BIGSERIAL   PRIMARY KEY,

  workspace_id    UUID        NOT NULL REFERENCES workspaces(id)    ON DELETE CASCADE,

  -- NULL when the error is workspace-level (e.g. integration token expired
  -- before we could identify which repo failed)
  repository_id   UUID        REFERENCES repositories(id)           ON DELETE SET NULL,

  -- Category of failure
  error_type      TEXT        NOT NULL
                  CHECK (error_type IN (
                    'poll_failed',        -- background polling job could not fetch events
                    'api_rate_limited',   -- platform API returned 429; polling backed off
                    'api_auth_failed',    -- platform API returned 401/403 (token expired)
                    'api_unavailable',    -- platform API returned 5xx
                    'resync_failed',      -- admin-triggered manual resync failed
                    'normalization_error' -- event fetched but normalization threw
                  )),

  -- The sub-event or platform event type that was being processed when the
  -- failure occurred. NULL for generic errors. Examples: 'push', 'pull_request'.
  event_type      TEXT,

  -- Human-readable error detail (no secrets, no PII — Rules §11.6.1)
  failure_reason  TEXT        NOT NULL,

  -- Number of retries performed before giving up (0 = first attempt failed)
  retry_count     SMALLINT    NOT NULL DEFAULT 0,

  -- HTTP status returned by the platform API (NULL for non-HTTP failures)
  platform_status INT,

  -- Correlation ID from the triggering job for cross-referencing logs
  correlation_id  TEXT,

  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Admin list view: most recent errors first per workspace
CREATE INDEX sync_errors_workspace_created_idx
  ON sync_errors (workspace_id, created_at DESC);

-- Filter by repository
CREATE INDEX sync_errors_repository_created_idx
  ON sync_errors (repository_id, created_at DESC)
  WHERE repository_id IS NOT NULL;

-- Filter by type
CREATE INDEX sync_errors_workspace_type_idx
  ON sync_errors (workspace_id, error_type, created_at DESC);

-- =============================================================================
-- WORKSPACE_POLLING_CONFIG
-- One row per workspace. Stores the background polling interval and the
-- current BullMQ repeatable job key so it can be updated without orphaning
-- old schedules.
--
-- Polling job: ingestion.poll — runs every `interval_minutes` minutes.
-- On each run it fetches events since `last_sync_at` for every monitored
-- repo in the workspace, normalizes them via the same path as webhooks,
-- and updates `repositories.last_sync_at`.
-- =============================================================================
CREATE TABLE workspace_polling_config (
  -- PK = workspace_id makes ON CONFLICT DO UPDATE upserts idempotent and
  -- avoids a separate sequence table.
  workspace_id          UUID        PRIMARY KEY REFERENCES workspaces(id) ON DELETE CASCADE,

  -- Polling interval: 15–60 minutes (PRD §2.4 "configurable per workspace")
  interval_minutes      SMALLINT    NOT NULL DEFAULT 30
                        CHECK (interval_minutes BETWEEN 15 AND 60),

  -- Whether background polling is enabled for this workspace.
  -- Enabled by default; admin can disable if they only want webhook delivery.
  enabled               BOOLEAN     NOT NULL DEFAULT TRUE,

  -- The BullMQ repeatable job key for this workspace's polling job.
  -- Format: ingestion.poll:<workspace_id>
  -- Stored so we can REMOVE the old job before adding the new one when the
  -- interval changes. NULL until the first polling job is scheduled.
  bullmq_job_key        TEXT,

  -- When the polling job last successfully completed for this workspace.
  -- Updated at the end of each poll cycle; used to detect stale polling.
  last_polled_at        TIMESTAMPTZ,

  -- Timestamp of the last successful data fetch across any repo in this
  -- workspace (either webhook or poll). Used for workspace-level health.
  last_data_received_at TIMESTAMPTZ,

  created_at            TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at            TIMESTAMPTZ NOT NULL DEFAULT now()
);
