-- =============================================================================
-- 0008_project_setup.down.sql
-- Reverses 0008_project_setup.up.sql.
-- WARNING: drops all project, project-member, and project-repo data.
-- =============================================================================

DROP TABLE IF EXISTS project_repos    CASCADE;
DROP TABLE IF EXISTS project_members  CASCADE;
DROP TABLE IF EXISTS projects         CASCADE;
