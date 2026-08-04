-- 0043_project_aggregates_file_heatmap.down.sql
-- Removes the file_heatmap column added by the up migration.
-- Contract phase: safe to run once the application no longer references the column.

ALTER TABLE project_aggregates
  DROP COLUMN IF EXISTS file_heatmap;
