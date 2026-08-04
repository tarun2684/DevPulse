-- =============================================================================
-- 0061_workspace_settings_11_1.up.sql
-- Module 11.1 — Workspace Settings full implementation.
--
-- Changes (expand-only — no existing columns removed):
--
--   1. workspace_flags.pseudonymise_names BOOLEAN DEFAULT FALSE
--      The spec (PRD §11.1) places the pseudonymisation toggle in
--      workspace_flags, distinct from workspaces.pseudonymise which was
--      added in migration 0003 as a report-rendering hint.
--      workspace_flags.pseudonymise_names is the AUTHORITATIVE source for the
--      "replace developer names everywhere" switch (Rules §4.10.3).
--      Backfill from workspaces.pseudonymise so existing workspaces are
--      consistent.
--
--   2. workspaces.status TEXT CHECK ('active','pending_delete')
--      Supports the grace-window delete flow (PRD §11.1):
--        active        — normal operation
--        pending_delete — export job completed; hard-delete scheduled for
--                         delete_at (7-day grace window)
--      NULL → active for all existing rows; backfilled below.
--
--   3. workspaces.delete_at TIMESTAMPTZ
--      When status = 'pending_delete', set to now() + INTERVAL '7 days'.
--      The workspace.hard_delete BullMQ worker scans this column daily.
--      Distinct from deleted_at (soft-delete) — delete_at is the scheduled
--      cascade hard-delete timestamp.
--
--   4. workspace_billing table
--      Minimal billing-guard table.  Full Module 12 billing is a separate
--      sprint; this table exists so the delete-workspace endpoint can check
--      whether an active Stripe subscription blocks deletion (PRD §11.1).
--      One row per workspace.  subscription_status is TEXT (extensible).
--      Full Stripe webhook handling is in Module 12 — the INSERT into this
--      table is done by the billing module when a subscription is created.
--
-- Rules:
--   §6.4  — expand/contract; no destructive changes in this migration.
--   §5.6.5 — TEXT + CHECK for status; not a Postgres ENUM.
--   §5.5.1 — indexes added in this migration alongside the columns.
-- =============================================================================

-- ── 1. workspace_flags.pseudonymise_names ────────────────────────────────────

ALTER TABLE workspace_flags
  ADD COLUMN IF NOT EXISTS pseudonymise_names BOOLEAN NOT NULL DEFAULT FALSE;

COMMENT ON COLUMN workspace_flags.pseudonymise_names IS
  'PRD §14.6 / Rules §4.10.3: when TRUE all output surfaces replace developer '
  'names with stable pseudonyms.  Authoritative flag for pseudonymisation.';

-- Backfill: copy workspaces.pseudonymise → workspace_flags.pseudonymise_names
-- so pre-existing rows are consistent.  Idempotent (only touches FALSE rows).
UPDATE workspace_flags wf
SET pseudonymise_names = w.pseudonymise
FROM workspaces w
WHERE wf.workspace_id = w.id
  AND w.pseudonymise = TRUE
  AND wf.pseudonymise_names = FALSE;

-- ── 2. workspaces.status ─────────────────────────────────────────────────────

ALTER TABLE workspaces
  ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'active'
    CHECK (status IN ('active', 'pending_delete'));

-- Backfill soft-deleted rows: if deleted_at IS NOT NULL and status is still
-- 'active', they represent the old soft-delete path and should be treated as
-- active for the purpose of the new flow (hard-delete will be scheduled).
-- No update needed — DEFAULT 'active' is correct for all existing rows.

-- Index: worker scans for pending_delete workspaces.
CREATE INDEX IF NOT EXISTS workspaces_status_idx
  ON workspaces (status)
  WHERE status = 'pending_delete';

-- ── 3. workspaces.delete_at ──────────────────────────────────────────────────

ALTER TABLE workspaces
  ADD COLUMN IF NOT EXISTS delete_at TIMESTAMPTZ;

-- Index: hard-delete worker query — all workspaces past their delete_at.
CREATE INDEX IF NOT EXISTS workspaces_delete_at_idx
  ON workspaces (delete_at)
  WHERE delete_at IS NOT NULL;

-- ── 4. workspace_billing table ───────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS workspace_billing (
  workspace_id          UUID        PRIMARY KEY
                        REFERENCES workspaces(id) ON DELETE CASCADE,
  stripe_customer_id    TEXT,                        -- Stripe cus_xxx ID
  stripe_subscription_id TEXT,                       -- Stripe sub_xxx ID
  subscription_status   TEXT        NOT NULL DEFAULT 'none'
                        CHECK (subscription_status IN (
                          'none',        -- no subscription (free / trial)
                          'trialing',    -- trial active
                          'active',      -- paid subscription active
                          'past_due',    -- payment failed, grace period
                          'canceled',    -- subscription ended
                          'unpaid'       -- final failed state
                        )),
  plan_id               TEXT,                        -- 'free' | 'starter' | 'growth'
  current_period_end    TIMESTAMPTZ,                 -- subscription renewal date
  created_at            TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at            TIMESTAMPTZ NOT NULL DEFAULT now()
);

COMMENT ON TABLE workspace_billing IS
  'Minimal billing guard table for Module 11.1 delete check + Module 12 full implementation.';

COMMENT ON COLUMN workspace_billing.subscription_status IS
  'Stripe subscription lifecycle state.  active + trialing block workspace deletion.';

-- Index: deletion guard query — active/trialing subscriptions.
CREATE INDEX IF NOT EXISTS workspace_billing_status_idx
  ON workspace_billing (subscription_status)
  WHERE subscription_status IN ('active', 'trialing');

-- Backfill: insert default 'none' rows for all existing workspaces.
INSERT INTO workspace_billing (workspace_id)
SELECT id FROM workspaces
ON CONFLICT (workspace_id) DO NOTHING;
