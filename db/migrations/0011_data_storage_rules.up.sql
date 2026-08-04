-- =============================================================================
-- 0011_data_storage_rules.up.sql
-- PRD Module 2.7 — Data Storage Rules
--
-- Establishes the foundational storage infrastructure for all of Module 2:
--
--   raw_events          — append-only landing zone for all webhook payloads and
--                         historical backfill events.  RANGE-partitioned by month
--                         on received_at.  Source code content (diffs, patches,
--                         blob content) is NEVER stored — stripped at the ingestion
--                         boundary before any row reaches this table (Rules §5.7).
--
--   data_retention_jobs — audit trail for every retention enforcement run and
--                         partition management operation.
--
-- Partition strategy:
--   Monthly RANGE partitions named raw_events_YYYY_MM.
--   A DO block at the bottom creates 24 months of back-partitions and 2 months
--   of forward partitions so the table is ready for immediate use and backfill.
--   The partition-manager BullMQ worker (maintenance.manage_partitions) extends
--   this window daily and drops expired partitions after all workspaces' data
--   has passed their configured retention_months.
--
-- PK design:
--   BIGSERIAL id + received_at in PRIMARY KEY — required by PostgreSQL because
--   the partition key must appear in every unique constraint on a partitioned
--   table.  The sequence is global across all partitions, so ids are unique.
--
-- FK omission (documented exception to §5.6.6):
--   raw_events does not carry FK constraints on workspace_id, repository_id, or
--   integration_id.  Reason: at the ingestion rate expected (thousands of events
--   per second at peak), FK check overhead on every INSERT is unacceptable.
--   Referential integrity is enforced at the application layer (the normalization
--   worker validates IDs before inserting).
--
-- Down: 0011_data_storage_rules.down.sql
-- =============================================================================

-- =============================================================================
-- RAW_EVENTS  (partitioned parent — no data stored directly here)
-- =============================================================================
CREATE TABLE raw_events (
  id                BIGSERIAL     NOT NULL,

  -- Workspace / repo / integration context (application-enforced, no FK — see header)
  workspace_id      UUID          NOT NULL,
  repository_id     UUID,                   -- NULL for org-level events (webhooks on org)
  integration_id    UUID          NOT NULL,

  -- Event origin
  platform          TEXT          NOT NULL
                    CHECK (platform IN ('github', 'gitlab')),

  -- Closed set of event types tracked by DevPulse (Rules §5.6.5)
  event_type        TEXT          NOT NULL
                    CHECK (event_type IN (
                      'push',
                      'pr_opened', 'pr_updated', 'pr_merged', 'pr_closed',
                      'pr_review', 'pr_comment',
                      'mr_opened', 'mr_updated', 'mr_merged', 'mr_closed',
                      'mr_review', 'mr_comment',
                      'branch_created', 'branch_deleted',
                      'tag_created',
                      'force_push'
                    )),

  -- The platform's own delivery/event identifier.
  -- Used for idempotency at the normalisation layer (2.5); raw_events itself
  -- does not deduplicate — the normalisation worker does.
  platform_event_id TEXT          NOT NULL,

  -- Stripped webhook payload (source code fields removed before insert — §5.7).
  -- Only metadata is stored: author, timestamps, file paths, line counts.
  -- Diff hunks, patches, blob content are removed by payload-stripper.ts.
  raw_payload       JSONB         NOT NULL,

  -- Partition key — every partition covers one calendar month.
  received_at       TIMESTAMPTZ   NOT NULL DEFAULT now(),

  -- Both id and received_at must be in the PK because PostgreSQL requires the
  -- partition key to appear in every unique constraint on a partitioned table.
  PRIMARY KEY (id, received_at)

) PARTITION BY RANGE (received_at);

-- ── Indexes on the parent table (inherited by all partitions) ─────────────────

-- Workspace-scoped event listing (storage-stats, retention enforcement)
CREATE INDEX raw_events_workspace_received_idx
  ON raw_events (workspace_id, received_at DESC);

-- Repository-scoped listing (admin sync-status view)
CREATE INDEX raw_events_repository_received_idx
  ON raw_events (repository_id, received_at DESC)
  WHERE repository_id IS NOT NULL;

-- Platform-event ID lookup (normalization dedup check)
CREATE INDEX raw_events_platform_event_id_idx
  ON raw_events (platform_event_id);

-- Force-push fast lookup (anomaly detection worker checks this without scanning all events)
CREATE INDEX raw_events_force_push_idx
  ON raw_events (workspace_id, received_at DESC)
  WHERE event_type = 'force_push';

-- =============================================================================
-- DATA_RETENTION_JOBS
-- One row per enforcement run (per-workspace row-level delete or partition drop).
-- Retained indefinitely as an administrative audit trail.
-- =============================================================================
CREATE TABLE data_retention_jobs (
  id                   UUID        PRIMARY KEY DEFAULT gen_random_uuid(),

  -- NULL = partition-drop operation (not workspace-specific)
  workspace_id         UUID        REFERENCES workspaces(id) ON DELETE SET NULL,

  run_type             TEXT        NOT NULL
                       CHECK (run_type IN (
                         'scheduled',          -- daily per-workspace enforcement
                         'manual',             -- triggered via API
                         'partition_create',   -- worker created a new partition
                         'partition_drop'      -- worker dropped an expired partition
                       )),

  status               TEXT        NOT NULL DEFAULT 'running'
                       CHECK (status IN ('running', 'completed', 'failed')),

  -- Cutoff date used for this run (NULL for partition_create runs)
  cutoff_date          TIMESTAMPTZ,

  -- Metrics
  raw_events_deleted   BIGINT      NOT NULL DEFAULT 0,
  partitions_created   SMALLINT    NOT NULL DEFAULT 0,
  partitions_dropped   SMALLINT    NOT NULL DEFAULT 0,

  -- For failed runs
  error_message        TEXT,

  started_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
  completed_at         TIMESTAMPTZ,
  created_at           TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX data_retention_jobs_workspace_idx
  ON data_retention_jobs (workspace_id, started_at DESC)
  WHERE workspace_id IS NOT NULL;

CREATE INDEX data_retention_jobs_started_at_idx
  ON data_retention_jobs (started_at DESC);

-- =============================================================================
-- INITIAL MONTHLY PARTITIONS
-- Creates partitions from 24 months ago through 2 months from now.
-- 24 months covers the maximum configurable retention period (workspaces.retention_months
-- is bounded 3–24).  2 months ahead provides a safety buffer so new events
-- always have a partition to land in even if the maintenance worker is delayed.
--
-- Uses EXECUTE with IF NOT EXISTS so this block is safe to re-run (idempotent).
-- The partition-manager BullMQ worker (maintenance.manage_partitions) extends
-- this window daily going forward.
-- =============================================================================
DO $$
DECLARE
  v_loop_month     DATE;
  v_start_month    DATE := DATE_TRUNC('month', NOW() - INTERVAL '24 months');
  v_end_month      DATE := DATE_TRUNC('month', NOW() + INTERVAL '2 months');
  v_partition_name TEXT;
  v_from_ts        TEXT;
  v_to_ts          TEXT;
BEGIN
  v_loop_month := v_start_month;

  WHILE v_loop_month <= v_end_month LOOP
    v_partition_name := 'raw_events_' || TO_CHAR(v_loop_month, 'YYYY_MM');
    v_from_ts        := TO_CHAR(v_loop_month,                         'YYYY-MM-DD HH24:MI:SS TZ');
    v_to_ts          := TO_CHAR(v_loop_month + INTERVAL '1 month',    'YYYY-MM-DD HH24:MI:SS TZ');

    EXECUTE format(
      $sql$
        CREATE TABLE IF NOT EXISTS %I
        PARTITION OF raw_events
        FOR VALUES FROM (%L::timestamptz) TO (%L::timestamptz)
      $sql$,
      v_partition_name, v_from_ts, v_to_ts
    );

    v_loop_month := v_loop_month + INTERVAL '1 month';
  END LOOP;

  RAISE NOTICE 'Created/verified % months of raw_events partitions (%  to %)',
    (v_end_month - v_start_month) / 30 + 1,
    TO_CHAR(v_start_month, 'YYYY-MM'),
    TO_CHAR(v_end_month,   'YYYY-MM');
END
$$;
