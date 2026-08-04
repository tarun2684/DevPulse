-- =============================================================================
-- 0011_data_storage_rules.down.sql
-- Reverses 0011_data_storage_rules.up.sql.
-- CASCADE on raw_events drops all child monthly partitions automatically.
-- WARNING: destroys all raw event data.
-- =============================================================================

DROP TABLE IF EXISTS data_retention_jobs  CASCADE;
DROP TABLE IF EXISTS raw_events           CASCADE;  -- cascades to all partitions
