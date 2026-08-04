-- insert_scheduled_export.sql
-- Inserts a new scheduled export configuration.
-- $1  workspace_id        uuid
-- $2  created_by_user_id  uuid (nullable — SET NULL on user delete)
-- $3  kind                text  ('metrics_csv' | 'developer_summary_csv' | 'project_summary_csv' | 'anomaly_log_csv')
-- $4  recipient_email     text
-- $5  frequency           text  ('weekly' | 'monthly')
-- $6  scope               jsonb (kind-specific filter config)
-- $7  next_run_at         timestamptz (computed by service from frequency + workspace TZ)
INSERT INTO scheduled_exports (
  workspace_id,
  created_by_user_id,
  kind,
  recipient_email,
  frequency,
  scope,
  next_run_at
)
VALUES (
  $1::uuid,
  $2::uuid,
  $3::text,
  $4::text,
  $5::text,
  $6::jsonb,
  $7::timestamptz
)
RETURNING
  id,
  workspace_id,
  created_by_user_id,
  kind,
  recipient_email,
  frequency,
  scope,
  active,
  next_run_at,
  last_run_at,
  last_run_status,
  created_at,
  updated_at;
