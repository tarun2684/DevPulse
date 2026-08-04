-- =============================================================================
-- 0053_personal_goals.down.sql  — rollback for 0053_personal_goals.up.sql
-- =============================================================================

-- 1. Drop personal_goals (indexes dropped automatically with the table).
DROP TABLE IF EXISTS personal_goals;

-- 2. Contract: remove the opt-in column added in the expand phase.
ALTER TABLE memberships DROP COLUMN IF EXISTS ai_encouragement_opt_in;
