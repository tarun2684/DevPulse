-- 0065_billing_subscriptions.down.sql
--
-- Reverses the expand performed in 0065_billing_subscriptions.up.sql.
-- Restores workspace_billing to the 0061 stub shape.

-- ── Reverse step 11 / 10 / 9 — drop indexes and comments ─────────────────────

DROP INDEX IF EXISTS workspace_billing_stripe_customer_idx;
DROP INDEX IF EXISTS workspace_billing_status_active_idx;

-- Restore the 0061 status index
CREATE INDEX IF NOT EXISTS workspace_billing_status_idx
  ON workspace_billing (subscription_status)
  WHERE subscription_status IN ('active', 'trialing');

-- ── Reverse step 8 — restore plan_id stub column ─────────────────────────────

ALTER TABLE workspace_billing
  ADD COLUMN IF NOT EXISTS plan_id TEXT;

UPDATE workspace_billing SET plan_id = plan;

-- ── Reverse step 7 — drop UNIQUE on stripe_subscription_id ───────────────────

ALTER TABLE workspace_billing
  DROP CONSTRAINT IF EXISTS workspace_billing_stripe_sub_id_unique;

-- ── Reverse steps 5/6 — restore old status CHECK and DEFAULT ─────────────────

ALTER TABLE workspace_billing
  DROP CONSTRAINT IF EXISTS workspace_billing_status_check;

-- status values that were removed in up ('none', 'unpaid') — restore via DEFAULT
ALTER TABLE workspace_billing
  ALTER COLUMN subscription_status SET DEFAULT 'none';

UPDATE workspace_billing
SET subscription_status = 'none'
WHERE subscription_status IN ('trialing', 'active', 'past_due', 'canceled', 'grace')
  AND stripe_subscription_id IS NULL;

ALTER TABLE workspace_billing
  ADD CONSTRAINT workspace_billing_subscription_status_check
    CHECK (subscription_status IN (
      'none', 'trialing', 'active', 'past_due', 'canceled', 'unpaid'
    ));

-- ── Reverse step 4 — drop plan CHECK ─────────────────────────────────────────

ALTER TABLE workspace_billing
  DROP CONSTRAINT IF EXISTS workspace_billing_plan_check;

-- ── Reverse step 3/2 — drop plan column ──────────────────────────────────────

ALTER TABLE workspace_billing
  DROP COLUMN IF EXISTS plan;

-- ── Reverse step 1 — drop new columns ────────────────────────────────────────

ALTER TABLE workspace_billing
  DROP COLUMN IF EXISTS billing_interval,
  DROP COLUMN IF EXISTS trial_ends_at,
  DROP COLUMN IF EXISTS current_period_start,
  DROP COLUMN IF EXISTS grace_until,
  DROP COLUMN IF EXISTS canceled_at;
