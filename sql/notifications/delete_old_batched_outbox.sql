-- Purge flushed batched_outbox rows older than 30 days.
-- Only deletes rows that have already been flushed (flushed_at IS NOT NULL)
-- to avoid losing pending batches. Batched with LIMIT to avoid long table locks.
--
-- $1  batch_size  int  (e.g. 10000)
-- Returns: deleted_count int
WITH deleted AS (
  DELETE FROM batched_outbox
  WHERE id IN (
    SELECT id
    FROM   batched_outbox
    WHERE  flushed_at IS NOT NULL
      AND  flushed_at < now() - interval '30 days'
    LIMIT  $1::int
    FOR UPDATE SKIP LOCKED
  )
  RETURNING id
)
SELECT count(*)::int AS deleted_count FROM deleted;
