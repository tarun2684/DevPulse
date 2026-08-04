-- $1  workspace_id       uuid
-- $2  daily_sections     jsonb
-- $3  weekly_sections    jsonb
INSERT INTO report_settings (workspace_id, daily_sections, weekly_sections, updated_at)
VALUES ($1::uuid, $2::jsonb, $3::jsonb, now())
ON CONFLICT (workspace_id) DO UPDATE
  SET daily_sections  = EXCLUDED.daily_sections,
      weekly_sections = EXCLUDED.weekly_sections,
      updated_at      = now()
RETURNING workspace_id, daily_sections, weekly_sections, updated_at;
