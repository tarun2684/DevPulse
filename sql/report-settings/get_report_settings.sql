-- Returns the report_settings row for the workspace, or no rows if not yet
-- customised (service falls back to in-memory defaults).
SELECT
  workspace_id,
  daily_sections,
  weekly_sections,
  updated_at
FROM report_settings
WHERE workspace_id = $1::uuid;
