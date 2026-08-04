-- 0043_project_aggregates_file_heatmap.up.sql
-- PRD §7.4 — Project KPI Dashboard: file change heatmap.
--
-- Expand phase (Rules §6.4): adds file_heatmap JSONB to project_aggregates.
-- The recompute worker (recompute-project-aggregate.worker.ts) is updated in
-- the same release to populate this column.  Existing rows safely receive
-- the DEFAULT '{}' without a data migration (no non-null data is lost).
--
-- file_heatmap shape: { "<file_path_bucket>": { "<YYYY-MM-DD>": <line_count> } }
--   - file_path_bucket: directory prefix truncated at depth 3, e.g. "src/modules/auth"
--   - line_count: lines_added + lines_removed for that bucket on that day
--   Only 'daily' period rows populate this field; 'weekly' rows leave it '{}'.
--
-- No index is added: this column is read as a full JSONB value during a
-- single-row fetch (one row per (project, period_type, period_start)).
-- A GIN index on a high-cardinality JSONB key set would be wider than the
-- data and slower to maintain (Rules §5.5.1).

ALTER TABLE project_aggregates
  ADD COLUMN IF NOT EXISTS file_heatmap JSONB NOT NULL DEFAULT '{}';

COMMENT ON COLUMN project_aggregates.file_heatmap IS
  'Per-file-path-bucket, per-day line change counts (lines_added+lines_removed). '
  'Populated by recompute-project-aggregate worker for period_type=daily only. '
  'Shape: { "<dir/depth3>": { "<YYYY-MM-DD>": <int> } }';
