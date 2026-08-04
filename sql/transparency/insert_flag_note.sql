-- Creates a new flag note for the developer.
-- Exactly one of insight_id / anomaly_id must be non-null (CHECK on table).
-- $1 membership_id       uuid
-- $2 insight_id          uuid | null
-- $3 anomaly_id          uuid | null
-- $4 body                text
INSERT INTO flag_notes (membership_id, insight_id, anomaly_id, body)
VALUES ($1::uuid, $2::uuid, $3::uuid, $4::text)
RETURNING
  id,
  membership_id,
  insight_id,
  anomaly_id,
  body,
  shared_with_manager,
  deleted_at,
  created_at,
  updated_at
