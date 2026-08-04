/* @name ListRawEventsForRepo */
-- Cursor-paginated list of raw events for a specific repository.
-- Used by the admin sync-status view and backfill debug tooling.
-- Ordered newest-first (most common admin access pattern).
-- Does NOT return raw_payload — only metadata columns.
-- Partition pruning applies when date range filters are tight.
--
-- Parameters:
--   $1  repository_id   UUID
--   $2  workspace_id    UUID  (scope guard)
--   $3  from_ts         TIMESTAMPTZ | NULL  (inclusive lower bound)
--   $4  to_ts           TIMESTAMPTZ | NULL  (inclusive upper bound)
--   $5  event_type      TEXT | NULL  (filter to specific type)
--   $6  cursor_id       BIGINT | NULL
--   $7  cursor_received TIMESTAMPTZ | NULL
--   $8  page_size       INTEGER  (capped at 100 by service layer)
SELECT
  id,
  workspace_id,
  repository_id,
  integration_id,
  platform,
  event_type,
  platform_event_id,
  received_at
FROM raw_events
WHERE repository_id  = $1::uuid
  AND workspace_id   = $2::uuid
  AND ($3::timestamptz IS NULL OR received_at >= $3::timestamptz)
  AND ($4::timestamptz IS NULL OR received_at <= $4::timestamptz)
  AND ($5::text IS NULL OR event_type = $5::text)
  AND ($6::bigint IS NULL OR $7::timestamptz IS NULL
       OR (received_at, id) < ($7::timestamptz, $6::bigint))
ORDER BY received_at DESC, id DESC
LIMIT LEAST($8::integer, 100);
