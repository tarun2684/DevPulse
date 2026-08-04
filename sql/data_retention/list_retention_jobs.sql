/* @name ListRetentionJobs */
-- Returns retention job history for a workspace (or all workspace-independent
-- partition operations when workspace_id is NULL).
-- Ordered newest-first.
--
-- Parameters:
--   $1  workspace_id   UUID | NULL  (NULL = partition ops only)
--   $2  include_all    BOOLEAN      (TRUE = include partition_create/drop runs)
--   $3  page_size      INTEGER      (capped at 50)
SELECT
  id,
  workspace_id,
  run_type,
  status,
  cutoff_date,
  raw_events_deleted,
  partitions_created,
  partitions_dropped,
  error_message,
  started_at,
  completed_at
FROM data_retention_jobs
WHERE ($1::uuid IS NULL OR workspace_id = $1::uuid)
  AND ($2::boolean IS TRUE OR run_type IN ('scheduled', 'manual'))
ORDER BY started_at DESC
LIMIT LEAST($3::integer, 50);
