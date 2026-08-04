-- =============================================================================
-- 0015_backfill_jobs.down.sql
-- Reverses 0015_backfill_jobs.up.sql.
-- WARNING: destroys all backfill job history and progress state.
-- =============================================================================

DROP TABLE IF EXISTS backfill_jobs CASCADE;
