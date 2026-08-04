/* @name UpdateRetentionJobStatus */
-- Updates a retention job on completion or failure.
-- Called by both the enforcement worker and partition manager on completion.
--
-- Parameters:
--   $1  job_id               UUID
--   $2  status               TEXT  ('completed' | 'failed')
--   $3  raw_events_deleted   BIGINT
--   $4  partitions_created   SMALLINT
--   $5  partitions_dropped   SMALLINT
--   $6  error_message        TEXT | NULL
UPDATE data_retention_jobs
SET
  status              = $2::text,
  raw_events_deleted  = $3::bigint,
  partitions_created  = $4::smallint,
  partitions_dropped  = $5::smallint,
  error_message       = $6::text,
  completed_at        = now()
WHERE id = $1::uuid
RETURNING id, workspace_id, run_type, status, raw_events_deleted,
          partitions_created, partitions_dropped, started_at, completed_at;
