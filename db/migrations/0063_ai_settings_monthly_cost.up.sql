-- Migration 0063 — Module 11.6: AI Settings monthly cost tracking
--
-- Extends workspace_ai_settings (created in 0024) with three monthly cost
-- columns and a reset timestamp (PRD §11.6).
--
-- Rationale:
--   Migration 0024 tracks a daily_cost_cap_usd_cents. Module 11.6 adds a
--   MONTHLY cap (monthly_cost_cap_cents) and a running monthly counter
--   (current_month_cost_cents) so the ai.cost_persist worker can:
--     1. Accumulate spend across the calendar month.
--     2. Alert admins at cost_alert_threshold_pct of the monthly cap.
--     3. Auto-disable AI when 100% is crossed.
--   The ai.cost_month_reset repeatable job resets current_month_cost_cents=0
--   and last_cost_reset_at=now() on the 1st of each month (workspace timezone).
--
-- Column notes (Rules §5.6.4 — money as BIGINT cents):
--   monthly_cost_cap_cents     — hard monthly budget in USD cents.
--                                Default $5,000/month = 500000 cents.
--   current_month_cost_cents   — running tally for the current calendar month.
--                                Reset to 0 by ai.cost_month_reset worker.
--   cost_alert_threshold_pct   — percentage at which an ai_cost_alert
--                                notification fires (Rules §9.10).
--                                SMALLINT; CHECK 50..100.
--   last_cost_reset_at         — timestamp of last monthly reset. Used by
--                                ai.cost_month_reset to avoid double-firing.
--
-- No individual-developer data — no ConsentGuard.
-- Changes to these columns are audited by the service layer (Rules §4.7.1).

ALTER TABLE workspace_ai_settings
  ADD COLUMN IF NOT EXISTS monthly_cost_cap_cents    BIGINT   NOT NULL DEFAULT 500000
    CONSTRAINT workspace_ai_settings_monthly_cap_pos CHECK (monthly_cost_cap_cents > 0),

  ADD COLUMN IF NOT EXISTS current_month_cost_cents  BIGINT   NOT NULL DEFAULT 0
    CONSTRAINT workspace_ai_settings_month_cost_nn   CHECK (current_month_cost_cents >= 0),

  ADD COLUMN IF NOT EXISTS cost_alert_threshold_pct  SMALLINT NOT NULL DEFAULT 80
    CONSTRAINT workspace_ai_settings_alert_pct_range CHECK (
      cost_alert_threshold_pct BETWEEN 50 AND 100
    ),

  ADD COLUMN IF NOT EXISTS last_cost_reset_at        TIMESTAMPTZ NOT NULL DEFAULT now();

COMMENT ON COLUMN workspace_ai_settings.monthly_cost_cap_cents
  IS 'Hard monthly AI cost budget in USD cents. Default $5,000. Module 11.6.';
COMMENT ON COLUMN workspace_ai_settings.current_month_cost_cents
  IS 'Running spend tally for the current calendar month in USD cents. Reset to 0 by ai.cost_month_reset worker.';
COMMENT ON COLUMN workspace_ai_settings.cost_alert_threshold_pct
  IS 'Alert fires when current_month_cost_cents >= this % of monthly_cost_cap_cents.';
COMMENT ON COLUMN workspace_ai_settings.last_cost_reset_at
  IS 'Timestamp of last monthly cost reset. Prevents double-firing by ai.cost_month_reset.';
