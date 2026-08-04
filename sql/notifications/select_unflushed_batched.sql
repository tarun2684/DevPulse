-- Retrieve all unflushed batched outbox rows for a user in a workspace.
-- Called by the notifications.batch.flush worker to compose a single
-- summary notification. ORDER BY enqueued_at ASC so the summary reads
-- chronologically.
--
-- $1::uuid = user_id
-- $2::uuid = workspace_id

SELECT
  id,
  user_id,
  workspace_id,
  notification_type,
  payload,
  enqueued_at,
  flushed_at,
  batch_id
FROM batched_outbox
WHERE user_id      = $1::uuid
  AND workspace_id = $2::uuid
  AND flushed_at   IS NULL
ORDER BY enqueued_at ASC;
