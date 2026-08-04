-- =============================================================================
-- 0012_webhooks.up.sql
-- PRD Module 2.1 — Webhook Registration
--
-- Adds:
--   webhooks         — one row per active webhook registration on a monitored
--                      repository.  Each webhook has its own HMAC secret stored
--                      in the vault (secret_ref pointer, never the raw secret).
--                      The external_webhook_id is the numeric ID returned by the
--                      platform API on successful registration — needed for
--                      deregistration and health verification.
--
--   webhook_failures — append-only error log for failed webhook deliveries and
--                      registration failures.  One row per failure event.
--                      Retained for admin visibility in integration management.
--
-- Design decisions:
--
--   One webhook per repository:
--     DevPulse registers exactly one webhook per monitored repository (not one
--     per integration), because GitHub and GitLab webhook events are scoped to
--     individual repos.  A workspace with 20 monitored repos across two GitHub
--     orgs will have 20 webhook rows.
--
--   secret_ref (vault pointer, never raw secret):
--     Each webhook has its own HMAC secret so that a compromised secret on one
--     repo cannot be used to forge events for another (Rules §11.1.5).
--     The vault path convention is:
--       workspaces/{workspace_id}/webhooks/{webhook_id}
--
--   registration_status state machine:
--     pending   → registered | failed
--     registered → deregistered | webhook_error
--     failed     → pending (on admin retry or re-monitoring)
--
--   FK to repositories with ON DELETE CASCADE:
--     Removing a repository record removes its webhook row.  The background
--     deregistration job fires before the repository is deleted; this cascade
--     is the final safety net.
--
-- Depends on: 0006_repository_selection.up.sql (repositories table)
-- Down: 0012_webhooks.down.sql
-- =============================================================================

-- =============================================================================
-- WEBHOOKS
-- =============================================================================
CREATE TABLE webhooks (
  id                    UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id          UUID        NOT NULL REFERENCES workspaces(id)    ON DELETE CASCADE,
  repository_id         UUID        NOT NULL REFERENCES repositories(id)  ON DELETE CASCADE,
  integration_id        UUID        NOT NULL REFERENCES integrations(id)  ON DELETE CASCADE,

  -- Platform-assigned hook ID (numeric string).  NULL until the registration
  -- API call succeeds.  Required for deregistration and health endpoints.
  external_webhook_id   TEXT,

  -- URL that the platform delivers events to.
  -- Hardcoded to this application's receiver endpoint (never user-supplied).
  delivery_url          TEXT        NOT NULL,

  -- Vault key for this webhook's HMAC secret (never the raw secret).
  -- Convention: workspaces/{workspace_id}/webhooks/{webhook_id}
  secret_ref            TEXT        NOT NULL,

  -- Life-cycle state of the registration itself
  registration_status   TEXT        NOT NULL DEFAULT 'pending'
                        CHECK (registration_status IN (
                          'pending',       -- not yet attempted or queued for retry
                          'registering',   -- BullMQ job actively attempting registration
                          'registered',    -- platform returned 200/201; hook active
                          'failed',        -- all retries exhausted; admin notified
                          'deregistered'   -- explicitly removed from platform
                        )),

  -- Number of registration attempts so far (used for retry cap enforcement)
  registration_attempts SMALLINT    NOT NULL DEFAULT 0,

  -- Timestamp of the most recent registration attempt
  last_attempt_at       TIMESTAMPTZ,

  -- When the next retry should fire (NULL = not scheduled)
  retry_after           TIMESTAMPTZ,

  -- Delivery health — updated by the webhook receiver on each successful or
  -- failed delivery.  Independent of registration_status.
  delivery_health       TEXT        NOT NULL DEFAULT 'healthy'
                        CHECK (delivery_health IN (
                          'healthy',    -- last delivery acknowledged or no failures
                          'degraded',   -- some recent failures; polling compensating
                          'failed'      -- no successful deliveries in threshold period
                        )),

  -- Counts of deliveries in the current health window
  consecutive_failures  INT         NOT NULL DEFAULT 0,
  last_delivery_at      TIMESTAMPTZ,
  last_failure_at       TIMESTAMPTZ,

  created_at            TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at            TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Unique constraint: one active webhook per repository.
-- A deregistered webhook does not block re-registration.
CREATE UNIQUE INDEX webhooks_repository_active_uidx
  ON webhooks (repository_id)
  WHERE registration_status NOT IN ('deregistered', 'failed');

CREATE INDEX webhooks_workspace_id_idx
  ON webhooks (workspace_id);

-- Fast lookup by platform delivery ID when the receiver validates a payload
CREATE INDEX webhooks_repository_id_idx
  ON webhooks (repository_id);

-- Maintenance job index: find webhooks due for retry
CREATE INDEX webhooks_pending_retry_idx
  ON webhooks (retry_after)
  WHERE registration_status = 'pending' AND retry_after IS NOT NULL;

-- =============================================================================
-- WEBHOOK_FAILURES
-- Append-only log of delivery failures and registration errors.
-- Admin-visible in integration management UI.
-- =============================================================================
CREATE TABLE webhook_failures (
  id              BIGSERIAL   PRIMARY KEY,

  workspace_id    UUID        NOT NULL REFERENCES workspaces(id)   ON DELETE CASCADE,

  -- May be NULL if we can't resolve the repository (e.g. unknown platform event ID)
  repository_id   UUID        REFERENCES repositories(id)  ON DELETE SET NULL,
  webhook_id      UUID        REFERENCES webhooks(id)       ON DELETE SET NULL,

  -- Type of failure (narrow enum — use 'delivery' for incoming payloads,
  -- 'registration' for outbound API failures, 'deregistration' for teardown)
  failure_type    TEXT        NOT NULL
                  CHECK (failure_type IN (
                    'delivery',        -- platform sent a payload we could not process
                    'registration',    -- we failed to register the webhook on the platform
                    'deregistration',  -- we failed to remove the webhook on the platform
                    'signature_invalid' -- received payload with bad HMAC signature
                  )),

  -- HTTP status code from the platform (NULL for outbound errors or network failures)
  platform_status INT,

  -- Human-readable error detail (no PII, no secrets — Rules §11.6.1)
  error_message   TEXT        NOT NULL,

  -- Which delivery attempt this was (0-indexed)
  attempt_number  SMALLINT    NOT NULL DEFAULT 0,

  -- Platform's own event delivery ID (for cross-reference in platform webhook logs)
  platform_event_id TEXT,

  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX webhook_failures_workspace_created_idx
  ON webhook_failures (workspace_id, created_at DESC);

CREATE INDEX webhook_failures_repository_idx
  ON webhook_failures (repository_id, created_at DESC)
  WHERE repository_id IS NOT NULL;
