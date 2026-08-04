-- Fetches a single non-deleted flag note, asserting membership ownership.
-- $1 note_id         uuid
-- $2 membership_id   uuid
SELECT
  id,
  membership_id,
  insight_id,
  anomaly_id,
  body,
  shared_with_manager,
  deleted_at,
  created_at,
  updated_at
FROM   flag_notes
WHERE  id            = $1::uuid
  AND  membership_id = $2::uuid
  AND  deleted_at    IS NULL
