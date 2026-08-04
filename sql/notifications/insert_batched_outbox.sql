-- Stage one notification entry in the batched outbox.
-- Called when a user's preference for a given type is frequency='batched'.
-- The notifications.batch.flush worker drains this into a summary notification.
-- payload must be post-consent-projection (same invariant as notifications.payload).
--
-- $1::uuid  = user_id
-- $2::uuid  = workspace_id
-- $3::text  = notification_type
-- $4::jsonb = payload  (post-consent-projection)

INSERT INTO batched_outbox (user_id, workspace_id, notification_type, payload)
VALUES ($1::uuid, $2::uuid, $3::text, $4::jsonb)
RETURNING
  id,
  user_id,
  workspace_id,
  notification_type,
  payload,
  enqueued_at,
  flushed_at;
