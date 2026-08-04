-- =============================================================================
-- 0014_raw_event_header.down.sql
-- Reverses 0014_raw_event_header.up.sql.
--
-- Drops the event_header column from raw_events.
-- PostgreSQL automatically propagates to all child partitions.
-- =============================================================================

ALTER TABLE raw_events
  DROP COLUMN IF EXISTS event_header;
