-- =============================================================================
-- 0052_kudos.down.sql  — rollback for 0052_kudos.up.sql
-- =============================================================================

-- 1. Drop notifications FK (contract phase for the expand added in up.sql).
DROP INDEX IF EXISTS notifications_source_kudos_idx;
ALTER TABLE notifications DROP COLUMN IF EXISTS source_kudos_id;

-- 2. Drop kudos_daily_counts (no dependents).
DROP TABLE IF EXISTS kudos_daily_counts;

-- 3. Drop kudos (indexes dropped automatically with the table).
DROP TABLE IF EXISTS kudos;
