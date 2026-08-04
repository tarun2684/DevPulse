-- =============================================================================
-- 0036_weekly_digest.down.sql
-- Reverses 0036_weekly_digest.up.sql
-- =============================================================================

-- 2. Drop weekly_narrative_cache
DROP TABLE IF EXISTS weekly_narrative_cache;

-- 1. Restore report_sections.section_key CHECK to daily-only keys
--    and restore the original singleton uniqueness index.

DROP INDEX IF EXISTS report_sections_singleton_uidx;

ALTER TABLE report_sections
  DROP CONSTRAINT report_sections_section_key_check;

ALTER TABLE report_sections
  ADD CONSTRAINT report_sections_section_key_check
  CHECK (section_key IN (
    'header', 'per_member', 'aggregate', 'project_summary', 'highlight', 'risk_flags'
  ));

CREATE UNIQUE INDEX report_sections_singleton_uidx
  ON report_sections (report_id, section_key)
  WHERE section_key != 'per_member';
