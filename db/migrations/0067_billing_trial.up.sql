-- 0067_billing_trial.up.sql
--
-- Module 12.2 — Trial.
--
-- Adds trial_used flag to workspace_billing.
-- This is the only new column: trial state (plan, status, trial_ends_at)
-- already lives in workspace_billing from migration 0065.
--
-- trial_used prevents a workspace from starting a second trial after the first
-- one expires. Once set to true it is never reset — not even on plan upgrade.
--
-- Rollback: 0067_billing_trial.down.sql

ALTER TABLE workspace_billing
  ADD COLUMN IF NOT EXISTS trial_used BOOLEAN NOT NULL DEFAULT false;

COMMENT ON COLUMN workspace_billing.trial_used IS
  'True once a trial has ever been started for this workspace.
Prevents restarting a trial after expiry or cancellation.
Never reset — persists across plan upgrades and downgrades (Module 12.2).';

-- Index: the expiry worker queries status=trialing AND trial_ends_at < now().
-- The existing workspace_billing_status_active_idx covers status=trialing.
-- A partial index on trialing rows gives the expiry worker a tight scan.
CREATE INDEX workspace_billing_trialing_expires_idx
  ON workspace_billing (trial_ends_at)
  WHERE subscription_status = 'trialing';
