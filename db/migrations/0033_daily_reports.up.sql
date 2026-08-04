-- =============================================================================
-- 0033_daily_reports.up.sql
-- PRD Module 5.1 — Daily Report Engine: Report Generation
--
-- Adds the core report storage for the daily report pipeline:
--
--   reports          — one row per (workspace, type, period_date). The
--                       UNIQUE constraint is the hard guarantee of "exactly
--                       one report per workspace per day" (PRD §5.1). Status
--                       state machine: pending -> generating -> delivered, or
--                       pending -> generating -> failed.
--
--   report_sections   — structured payload pieces (header, per-member,
--                       aggregate, project summary, highlight, risk flags),
--                       one row per section per report. JSONB because each
--                       section_key has a materially different shape (Rules
--                       §5.6.7 — JSONB for genuinely schemaless data).
--
--   report_runs       — idempotency / retry tracking per (workspace, type,
--                       period_date), mirroring insight_generation_runs
--                       (migration 0025). Gives reports.daily.generate a
--                       single row to check before doing any work, so
--                       replays are safe (Rules §5.2.5, §12.3).
--
-- Consent (Rules §4): report_sections.payload for 'per_member' rows contains
-- named individual data ONLY for developers with metrics_consent at
-- generation time; non-consented developers' metrics are folded into the
-- single 'aggregate' section row with no names (Rules §4.3). This is
-- enforced by the application layer (reports.service.ts) — the schema does
-- not (and cannot) enforce per-row consent, matching the pattern used by
-- insights (migration 0025).
--
-- Depends on: 0001_core_platform.up.sql (workspaces)
-- Down: 0033_daily_reports.down.sql
-- =============================================================================

-- ---------------------------------------------------------------------------
-- reports
-- ---------------------------------------------------------------------------
CREATE TABLE reports (
  id            UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id  UUID        NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,

  -- Only 'daily' is populated by this migration's worker; 'weekly' (Module 6)
  -- reuses this table in a later migration without a schema change.
  type          TEXT        NOT NULL CHECK (type IN ('daily', 'weekly')),

  -- The workspace-local calendar date this report covers (PRD §5.1: previous
  -- calendar day, or the most recent active day when weekend_skip applies).
  period_date   DATE        NOT NULL,

  status        TEXT        NOT NULL DEFAULT 'pending'
                CHECK (status IN ('pending', 'generating', 'delivered', 'failed')),

  -- Populated when status = 'failed'. Cleared (set back to NULL) on a
  -- successful retry. User-safe text only — never a raw DB/HTTP error
  -- (Rules §8.4.5).
  error         TEXT,

  -- Number of generation attempts so far. BullMQ also tracks attemptsMade on
  -- the job itself; this column persists the count across job replays /
  -- manual regenerate calls for observability and the admin UI.
  retry_count   SMALLINT    NOT NULL DEFAULT 0,

  -- Set when status transitions to 'delivered'.
  generated_at  TIMESTAMPTZ,

  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now(),

  -- PRD §5.1: "One report per workspace per day." This is the enforcement
  -- point — INSERT ... ON CONFLICT DO NOTHING on this constraint is how
  -- reports.daily.trigger guarantees idempotency at the DB level.
  UNIQUE (workspace_id, type, period_date)
);

-- Supports: "list reports for a workspace, newest first, optionally filtered
-- by type" (GET /api/v1/reports — Module 13.1 Report History).
CREATE INDEX reports_workspace_type_period_idx
  ON reports (workspace_id, type, period_date DESC);

-- Supports: "find all reports currently stuck in pending/generating" — used
-- by ops dashboards and DLQ-replay tooling (Rules §12.7).
CREATE INDEX reports_status_idx
  ON reports (status)
  WHERE status IN ('pending', 'generating');

-- ---------------------------------------------------------------------------
-- report_sections
-- ---------------------------------------------------------------------------
CREATE TABLE report_sections (
  id          UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  report_id   UUID        NOT NULL REFERENCES reports(id) ON DELETE CASCADE,

  -- Closed set of section kinds for the Module 5.2 Manager Daily Digest and
  -- Module 5.3 Developer Daily Card. 'per_member' rows are emitted once per
  -- consented developer; everything else is at most one row per report.
  section_key TEXT        NOT NULL
              CHECK (section_key IN (
                'header', 'per_member', 'aggregate', 'project_summary',
                'highlight', 'risk_flags'
              )),

  -- Schemaless by design (Rules §5.6.7) — each section_key has a distinct
  -- shape documented in reports.service.ts / openapi.yaml. Never contains
  -- source code or diff content (Rules §5.7.1 — these payloads are built
  -- exclusively from pre-computed aggregate/score/insight tables).
  payload     JSONB       NOT NULL,

  -- Render order within the report. 'per_member' rows share ordinal ranges
  -- but are additionally orderable by payload->>'membership_id' for stable
  -- pagination if ever needed.
  ordinal     SMALLINT    NOT NULL,

  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Supports: "all sections for one report, in render order" (GET
-- /api/v1/reports/:id — full report payload).
CREATE INDEX report_sections_report_ordinal_idx
  ON report_sections (report_id, ordinal);

-- Non-'per_member' sections are singletons per report — prevents accidental
-- duplicate inserts on a replayed generation job (defence in depth alongside
-- the application-level idempotency check via report_runs).
CREATE UNIQUE INDEX report_sections_singleton_uidx
  ON report_sections (report_id, section_key)
  WHERE section_key != 'per_member';

-- ---------------------------------------------------------------------------
-- report_runs
-- ---------------------------------------------------------------------------
CREATE TABLE report_runs (
  workspace_id  UUID        NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  type          TEXT        NOT NULL CHECK (type IN ('daily', 'weekly')),
  period_date   DATE        NOT NULL,

  -- Mirrors reports.status but tracks the *generation attempt* lifecycle
  -- independently of the user-visible report row — in particular this row
  -- exists even before the corresponding 'reports' row is created, so the
  -- trigger job can detect "already attempted" without a join.
  status        TEXT        NOT NULL DEFAULT 'pending'
                CHECK (status IN ('pending', 'running', 'complete', 'failed')),

  -- The report row produced by this run, once created. NULL until the first
  -- INSERT into reports succeeds.
  report_id     UUID        REFERENCES reports(id) ON DELETE SET NULL,

  attempt_count SMALLINT    NOT NULL DEFAULT 0,

  -- User-safe error summary from the most recent failed attempt (Rules §8.4.5).
  last_error    TEXT,

  started_at    TIMESTAMPTZ,
  finished_at   TIMESTAMPTZ,

  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now(),

  PRIMARY KEY (workspace_id, type, period_date)
);
