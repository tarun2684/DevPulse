-- Upserts the developer's own read/dismiss status for an insight or anomaly.
-- $1 membership_id  uuid
-- $2 item_type      text  ('insight' | 'anomaly')
-- $3 item_id        uuid
-- $4 status         text  ('acknowledged' | 'dismissed')
INSERT INTO developer_item_status (membership_id, item_type, item_id, status)
VALUES ($1::uuid, $2::text, $3::uuid, $4::text)
ON CONFLICT (membership_id, item_type, item_id)
  DO UPDATE SET
    status     = EXCLUDED.status,
    updated_at = now()
RETURNING id, membership_id, item_type, item_id, status, updated_at
