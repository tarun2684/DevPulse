-- Migration 0038 — Weekly Manager Summary section keys (Module 6.2)
--
-- Extends the report_sections.section_key CHECK constraint to include the
-- six new Manager Weekly Summary section keys produced by Module 6.2:
--
--   weekly_manager_velocity       — team velocity trend (commits this/last/4-week rolling)
--   weekly_manager_top_contributor — top CCS scorer, consent-gated name
--   weekly_manager_most_improved  — biggest positive CCS trend_7d delta, consent-gated
--   weekly_manager_project_momentum — accelerated/slowed projects (3+ week trend)
--   weekly_manager_pr_health      — avg cycle time, oldest open PR, review rate
--   weekly_manager_wow_chart      — week-over-week daily commits + PRs merged chart data
--
-- No new tables. The singleton uniqueness index (one row per section_key per
-- report_id) already excludes 'per_member' and 'weekly_per_member' via a
-- partial unique index. The new keys are all singletons (one row per report),
-- so they must NOT be excluded — the existing partial index handles them.
--
-- Expand phase only. No data migration required.

-- 1. Drop the existing CHECK so we can recreate it with expanded values.
ALTER TABLE report_sections
  DROP CONSTRAINT IF EXISTS report_sections_section_key_check;

-- 2. Recreate CHECK including the six new weekly_manager_* keys.
ALTER TABLE report_sections
  ADD CONSTRAINT report_sections_section_key_check CHECK (
    section_key IN (
      -- daily report keys (Module 5)
      'header',
      'per_member',
      'aggregate',
      'project_summary',
      'highlight',
      'risk_flags',
      -- weekly digest keys (Module 6.1)
      'weekly_team_summary',
      'weekly_per_member',
      'weekly_aggregate',
      'weekly_highlight',
      'weekly_heartbeat',
      -- weekly manager summary keys (Module 6.2)
      'weekly_manager_velocity',
      'weekly_manager_top_contributor',
      'weekly_manager_most_improved',
      'weekly_manager_project_momentum',
      'weekly_manager_pr_health',
      'weekly_manager_wow_chart'
    )
  );

-- 3. The singleton uniqueness index already excludes multi-row keys
--    ('per_member', 'weekly_per_member'). All six new keys are singletons
--    so no change to the partial index is needed.
--    Verify the index exists; if the name differs in this environment the
--    next statement is a no-op.
--    (index name from migration 0036: report_sections_singleton_uidx)
