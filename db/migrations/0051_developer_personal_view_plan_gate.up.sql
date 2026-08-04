-- =============================================================================
-- 0051_developer_personal_view_plan_gate.up.sql
-- Module 9 — Developer Personal View (PRD §9.1, §12.1)
--
-- Developer Personal View is Growth-plan only per PRD §12.1.  All /me/*
-- endpoints gate on the workspace plan at request time via PlanResolver.
-- No schema is needed for the gate itself (PlanResolver is the runtime
-- authority), but we do need:
--
--   1.  activity_heatmap_cache — optional write-through cache for the
--       90-day GitHub-style contribution grid (PRD §9.1).  The grid is
--       computed on-the-fly from dev_daily_aggregates, but for workspaces
--       with dense history the 90-day scan is non-trivial, so we cache the
--       result keyed by (membership_id, as_of_date) with a 1-hour TTL.
--       The cache is populated by the personal-dashboard service after a
--       successful fresh computation and is read as a fast-path on
--       subsequent requests within the TTL window.
--
--       Why not Redis-only?  We store in Postgres as well so the DLQ worker
--       can warm the cache on first login and the personal dashboard loads
--       immediately even on cold-cache.  The Redis TTL (60 s per task spec)
--       is the hot path; the Postgres row is the warm path (1 h TTL).
--
--   2.  workspace_flags — add developer_personal_view_enabled column
--       (expand phase, nullable with default TRUE).  Lets future billing
--       code disable the feature gracefully without a migration at that
--       point.  PlanResolver is the primary gate; this flag is a secondary
--       workspace-level override (e.g. for a workspace on a legacy free plan
--       that grandfathered the feature off).
--
-- The personal dashboard reads exclusively from:
--   • dev_daily_aggregates  (migration 0019)
--   • dev_weekly_aggregates (migration 0020)
--   • commit_context_scores (migration 0023)
-- No new primary data tables are added in this migration.
--
-- Down: 0051_developer_personal_view_plan_gate.down.sql
-- =============================================================================

-- ---------------------------------------------------------------------------
-- 1.  activity_heatmap_cache
-- ---------------------------------------------------------------------------
--
-- Stores the serialised 90-day heatmap grid so repeated dashboard loads
-- within the warm-cache window skip the full dev_daily_aggregates range scan.
--
-- cache_payload is a JSONB array of { date: 'YYYY-MM-DD', commit_count: n }
-- objects, ordered date ASC.  The array always contains exactly 90 entries
-- (one per calendar day from as_of_date-89 to as_of_date, inclusive), with
-- commit_count = 0 for days with no activity.
--
-- expires_at: the service inserts/updates this row and sets
-- expires_at = now() + '1 hour'.  The personal-dashboard controller checks
-- expires_at > now() before using the cached value.
--
-- PRIMARY KEY (membership_id, as_of_date): one row per developer per
-- calendar day the heatmap was last requested for.  The as_of_date is the
-- local-date ceiling of the range (today in the workspace timezone).  This
-- key lets us serve the same cached grid for all requests on the same day
-- without unbounded row growth.
--
-- Rules §5.6.1  — UUID PK via gen_random_uuid() only where there is no
-- better natural key; here the composite (membership_id, as_of_date) is the
-- natural key so we use that.
-- Rules §5.6.3  — TIMESTAMPTZ, not TIMESTAMP.
-- Rules §5.6.6  — FK with explicit ON DELETE.
-- Rules §5.7    — no source-code content, only metadata.

CREATE TABLE activity_heatmap_cache (
  membership_id   UUID        NOT NULL
                  REFERENCES memberships(id) ON DELETE CASCADE,
  workspace_id    UUID        NOT NULL
                  REFERENCES workspaces(id)  ON DELETE CASCADE,

  -- The local-date upper bound of the 90-day window (workspace timezone).
  -- The full window is [as_of_date - 89 days, as_of_date].
  as_of_date      DATE        NOT NULL,

  -- Serialised heatmap; exactly 90 elements.
  -- Schema: [{ "date": "YYYY-MM-DD", "commit_count": 0 }, ...]
  cache_payload   JSONB       NOT NULL,

  -- Hard expiry; controller treats expired rows as cache-miss.
  expires_at      TIMESTAMPTZ NOT NULL,

  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now(),

  PRIMARY KEY (membership_id, as_of_date)
);

COMMENT ON TABLE activity_heatmap_cache IS
  'Write-through warm-path cache for the 90-day personal activity heatmap (PRD §9.1). '
  'Hot path is Redis (TTL 60 s). Warm path here (TTL 1 h, checked via expires_at).';

COMMENT ON COLUMN activity_heatmap_cache.as_of_date IS
  'Local-date ceiling of the 90-day window. Key uniqueness ensures one row per '
  'developer per calendar day — stale rows from prior days are never read '
  '(date mismatch) and are cleaned up by the weekly maintenance worker.';

COMMENT ON COLUMN activity_heatmap_cache.cache_payload IS
  'JSON array of 90 objects: [{"date":"YYYY-MM-DD","commit_count":N}, ...] ASC. '
  'Always 90 entries; commit_count is 0 for inactive days.';

-- Supports: controller warm-path lookup by (membership_id, as_of_date, expires_at).
-- The composite PK already covers (membership_id, as_of_date); we add expires_at
-- to enable the partial cache-hit check in a single index scan.
CREATE INDEX activity_heatmap_cache_expires_idx
  ON activity_heatmap_cache (membership_id, as_of_date, expires_at);

-- ---------------------------------------------------------------------------
-- 2.  workspace_flags — add developer_personal_view_enabled
-- ---------------------------------------------------------------------------
--
-- Expand phase (Rules §6.4): additive nullable column with a DEFAULT so
-- existing rows and new inserts are both valid.  The primary gate is the
-- PlanResolver; this flag is a workspace-level secondary override.

ALTER TABLE workspace_flags
  ADD COLUMN IF NOT EXISTS developer_personal_view_enabled BOOLEAN NOT NULL DEFAULT TRUE;

COMMENT ON COLUMN workspace_flags.developer_personal_view_enabled IS
  'PRD §9 / §12.1: secondary toggle for Developer Personal View. Primary gate '
  'is PlanResolver (Growth-only). When FALSE the /me/dashboard endpoint returns '
  '403 FEATURE_NOT_IN_PLAN even on Growth plan.';

-- Backfill: existing rows already satisfy the DEFAULT; explicit update is
-- idempotent and ensures the column is visible on rows inserted before this
-- migration ran in unusual migration ordering.
UPDATE workspace_flags
  SET developer_personal_view_enabled = TRUE
  WHERE developer_personal_view_enabled IS NULL;
