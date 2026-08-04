-- =============================================================================
-- 0014_raw_event_header.up.sql
-- PRD Module 2.5 — Data Normalization (fix)
--
-- Adds `event_header` column to raw_events to preserve the original platform
-- event header (X-GitHub-Event or X-Gitlab-Event) alongside the mapped internal
-- event_type.
--
-- Why this is needed:
--   The normalization worker (ingestion.normalize) re-maps the platform payload
--   to a NormalizedEventData shape using platform-specific mappers.  Those mappers
--   (github-event-mapper.ts, gitlab-event-mapper.ts) dispatch on the ORIGINAL
--   platform header — not on the already-mapped internal event_type string.
--
--   Without the original header, the worker cannot distinguish:
--     • X-GitHub-Event: push (body.forced=false) → 'push'
--     • X-GitHub-Event: push (body.forced=true)  → 'force_push'
--   Both land in raw_events.event_type = 'push' or 'force_push' depending on
--   when the receiver mapped it.  Storing the original header removes the
--   ambiguity and lets the mapper do its full analysis from the original signal.
--
--   For GitLab, the header distinction between 'Push Hook', 'Merge Request Hook',
--   and 'Note Hook' is essential and cannot be reconstructed from the mapped type.
--
-- The column is nullable (TEXT) so existing rows (backfilled events) are not
-- broken.  The webhook receiver (webhook-receiver.controller.ts) sets it on all
-- new insertions.  The normalization worker uses it when present; falls back to
-- event_type when null (for historical rows).
--
-- This is an EXPAND-only migration — no existing data is modified, no code that
-- reads raw_events is broken by the new nullable column.
--
-- Depends on: 0011_data_storage_rules.up.sql (raw_events)
-- Down: 0014_raw_event_header.down.sql
-- =============================================================================

-- ADD the column to the parent table.
-- PostgreSQL propagates nullable column additions to all existing partitions
-- automatically — no per-partition ALTER needed.
ALTER TABLE raw_events
  ADD COLUMN IF NOT EXISTS event_header TEXT;

COMMENT ON COLUMN raw_events.event_header IS
  'Original platform webhook event header: X-GitHub-Event value (e.g. push, pull_request) '
  'or X-Gitlab-Event value (e.g. Push Hook, Merge Request Hook). '
  'Used by the normalization worker to re-dispatch via platform-specific mappers. '
  'NULL for events received before migration 0014 (pre-header-capture).';
