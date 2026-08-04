-- Migration 0076: GDPR compliance tables (Module 14.6)
-- gdpr_requests: tracks Art.17 deletion and Art.20 export requests.
-- dpa_acknowledgements: records per-workspace DPA acceptance.

-- ── gdpr_requests ────────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS gdpr_requests (
  id             UUID         NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,

  -- user_id SET NULL on user row nullification (hard anonymisation step nulls the FK)
  user_id        UUID         REFERENCES users(id) ON DELETE SET NULL,

  -- nullable: null means cross-workspace (all workspaces the user belongs to)
  workspace_id   UUID         REFERENCES workspaces(id) ON DELETE SET NULL,

  kind           TEXT         NOT NULL CHECK (kind IN ('export', 'deletion')),
  status         TEXT         NOT NULL DEFAULT 'received'
                              CHECK (status IN ('received', 'running', 'complete', 'failed')),

  -- populated when kind='export' and status='complete'
  artifact_url   TEXT,

  -- Art.17 mandates processing within 30 days; set at INSERT time
  sla_deadline   TIMESTAMPTZ  NOT NULL,

  requested_at   TIMESTAMPTZ  NOT NULL DEFAULT now(),
  started_at     TIMESTAMPTZ,
  completed_at   TIMESTAMPTZ,

  -- captured on failure for on-call diagnosis
  error          TEXT,

  -- optional free-text for internal notes or secondary contact email for deletion
  notes          TEXT
);

-- Fast user-scoped listing (GET /me/gdpr/requests)
CREATE INDEX IF NOT EXISTS gdpr_requests_user_idx
  ON gdpr_requests (user_id, requested_at DESC);

-- SLA monitoring job: find rows approaching or past deadline
CREATE INDEX IF NOT EXISTS gdpr_requests_sla_idx
  ON gdpr_requests (status, sla_deadline)
  WHERE status IN ('received', 'running');

-- ── dpa_acknowledgements ──────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS dpa_acknowledgements (
  id               UUID        NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  workspace_id     UUID        NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  admin_user_id    UUID        NOT NULL REFERENCES users(id)      ON DELETE CASCADE,
  dpa_version      TEXT        NOT NULL,
  acknowledged_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- One record per workspace per DPA version is the natural cardinality.
-- We allow multiple (re-acknowledgements after version bump).
CREATE INDEX IF NOT EXISTS dpa_ack_workspace_idx
  ON dpa_acknowledgements (workspace_id, acknowledged_at DESC);
