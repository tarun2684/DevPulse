-- 0067_billing_trial.down.sql
-- Rolls back migration 0067: removes trial_used column and its index.

DROP INDEX IF EXISTS workspace_billing_trialing_expires_idx;

ALTER TABLE workspace_billing
  DROP COLUMN IF EXISTS trial_used;
