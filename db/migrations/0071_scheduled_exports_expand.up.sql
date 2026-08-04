-- Migration 0071: Expand scheduled_exports (created in 0064) — Module 13.3
--
-- The 0064 migration created a minimal stub for Module 11.7's read-only surface.
-- Module 13.3 owns create/update/delete and requires additional columns:
--   created_by_user_id  — admin who created the schedule (audit trail)
--   kind                — which CSV export type to generate
--   last_run_at         — populated after each worker run
--   last_run_status     — 'success' | 'failed'
--   updated_at          — mutable row tracking
--
-- Scope semantics change: Module 11.7 used a generic JSONB default. Module 13.3
-- scopes are kind-specific filter configs (projectId, membershipId) with no
-- date range — dates are computed at run time by the worker from frequency.
--
-- Uses expand/contract (Rules §6.4): new columns have defaults so existing rows
-- are not broken. The old DEFAULT on scope is dropped; it was never populated
-- by real data (Module 11.7 was read-only).

ALTER TABLE scheduled_exports
  ADD COLUMN IF NOT EXISTS created_by_user_id UUID
    REFERENCES users(id) ON DELETE SET NULL,

  ADD COLUMN IF NOT EXISTS kind TEXT NOT NULL DEFAULT 'metrics_csv'
    CONSTRAINT se_kind_ck CHECK (kind IN (
      'metrics_csv',
      'developer_summary_csv',
      'project_summary_csv',
      'anomaly_log_csv'
    )),

  ADD COLUMN IF NOT EXISTS last_run_at     TIMESTAMPTZ,

  ADD COLUMN IF NOT EXISTS last_run_status TEXT
    CONSTRAINT se_last_run_status_ck
    CHECK (last_run_status IN ('success', 'failed')),

  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT now();

-- Drop the generic scope default (kind-specific shape is enforced by service)
ALTER TABLE scheduled_exports
  ALTER COLUMN scope DROP DEFAULT;

-- Replace the old se_next_run_idx with the canonical scheduler index.
-- The old index covered (next_run_at WHERE active) but was named inconsistently.
DROP INDEX IF EXISTS se_next_run_idx;

CREATE INDEX IF NOT EXISTS se_active_next_run_idx
  ON scheduled_exports (next_run_at)
  WHERE active = TRUE;
