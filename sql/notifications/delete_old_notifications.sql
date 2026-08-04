-- Retention worker: delete notifications older than 90 days.
-- Called in a loop by notifications.retention BullMQ job until deleted_count=0.
-- Batched with LIMIT to avoid long table locks. notification_deliveries rows
-- are purged automatically via ON DELETE CASCADE on notification_id FK.
--
-- $1  batch_size  int  (e.g. 10000)
-- Returns: deleted_count int
WITH deleted AS (
  DELETE FROM notifications
  WHERE id IN (
    SELECT id
    FROM   notifications
    WHERE  created_at < now() - interval '90 days'
    LIMIT  $1::int
    FOR UPDATE SKIP LOCKED
  )
  RETURNING id
)
SELECT count(*)::int AS deleted_count FROM deleted;
