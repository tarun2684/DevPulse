/* @name CountRawEventsForWorkspace */
-- Exact row count for a workspace's raw events within an optional date range.
-- Used for storage statistics (admin view) and retention job reporting.
-- Partition pruning applies: PostgreSQL only scans partitions that overlap
-- the date range, making this efficient even at millions of rows.
--
-- For approximate counts (faster), see the storage-stats service which
-- can use pg_class.reltuples instead.
--
-- Parameters:
--   $1  workspace_id  UUID
--   $2  from_ts       TIMESTAMPTZ | NULL
--   $3  to_ts         TIMESTAMPTZ | NULL
SELECT COUNT(*)::bigint AS event_count
FROM raw_events
WHERE workspace_id = $1::uuid
  AND ($2::timestamptz IS NULL OR received_at >= $2::timestamptz)
  AND ($3::timestamptz IS NULL OR received_at <= $3::timestamptz);
