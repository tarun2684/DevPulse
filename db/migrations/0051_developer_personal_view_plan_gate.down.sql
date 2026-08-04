-- =============================================================================
-- 0051_developer_personal_view_plan_gate.down.sql
-- Reverses 0051_developer_personal_view_plan_gate.up.sql
-- =============================================================================

-- Remove the secondary flag column from workspace_flags (contract phase).
ALTER TABLE workspace_flags
  DROP COLUMN IF EXISTS developer_personal_view_enabled;

-- Drop the heatmap cache table.
DROP TABLE IF EXISTS activity_heatmap_cache;
