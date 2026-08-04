/* @name InsertRetentionJob */
-- Creates a new retention/partition management job record.
-- Called at the start of each enforcement or partition operation.
-- The job is updated via update_retention_job_status.sql on completion.
--
-- Parameters:
--   $1  workspace_id   UUID | NULL  (NULL for partition_create/drop runs)
--   $2  run_type       TEXT
--   $3  cutoff_date    TIMESTAMPTZ | NULL
INSERT INTO data_retention_jobs (workspace_id, run_type, cutoff_date, status)
VALUES ($1::uuid, $2::text, $3::timestamptz, 'running')
RETURNING id, workspace_id, run_type, status, cutoff_date, started_at;
