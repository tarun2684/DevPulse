-- Migration 0038 DOWN — Remove weekly_manager_* section keys
--
-- Restores report_sections.section_key CHECK to the state after migration 0036
-- (weekly digest keys without the six new manager keys).
--
-- WARNING: Any report_sections rows with the removed section_key values must
-- be deleted first, or this constraint add will fail. In practice, a rollback
-- of 0038 implies rolling back the application code that produces these rows
-- before running this migration.

DELETE FROM report_sections
  WHERE section_key IN (
    'weekly_manager_velocity',
    'weekly_manager_top_contributor',
    'weekly_manager_most_improved',
    'weekly_manager_project_momentum',
    'weekly_manager_pr_health',
    'weekly_manager_wow_chart'
  );

ALTER TABLE report_sections
  DROP CONSTRAINT IF EXISTS report_sections_section_key_check;

ALTER TABLE report_sections
  ADD CONSTRAINT report_sections_section_key_check CHECK (
    section_key IN (
      'header',
      'per_member',
      'aggregate',
      'project_summary',
      'highlight',
      'risk_flags',
      'weekly_team_summary',
      'weekly_per_member',
      'weekly_aggregate',
      'weekly_highlight',
      'weekly_heartbeat'
    )
  );
