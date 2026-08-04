/* @name DeleteRawEventsBatch */
-- Deletes a batch of raw events for a workspace older than the cutoff timestamp.
-- Returns the count of rows deleted in this batch.
--
-- Batching (LIMIT $3) keeps transactions short (Rules §5.4.4) and prevents
-- holding long-running locks.  The caller loops until deleted_count = 0.
--
-- PostgreSQL partition pruning makes this efficient: only partitions whose
-- received_at range overlaps received_at < $2 are scanned.
--
-- Parameters:
--   $1  workspace_id  UUID
--   $2  cutoff_ts     TIMESTAMPTZ  (delete rows older than this)
--   $3  batch_limit   INTEGER      (default 1000 from worker)
WITH deleted AS (
  DELETE FROM raw_events
  WHERE id IN (
    SELECT id
    FROM raw_events
    WHERE workspace_id = $1::uuid
      AND received_at  < $2::timestamptz
    LIMIT $3::integer
    -- No ORDER BY — order is not important for batch deletes; skip sort cost
  )
  RETURNING id
)
SELECT COUNT(*)::bigint AS deleted_count FROM deleted;
