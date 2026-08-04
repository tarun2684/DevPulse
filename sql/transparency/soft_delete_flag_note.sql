-- Soft-deletes a flag note (sets deleted_at = now()).
-- $1 note_id         uuid
-- $2 membership_id   uuid
UPDATE flag_notes
SET
  deleted_at = now(),
  updated_at = now()
WHERE  id            = $1::uuid
  AND  membership_id = $2::uuid
  AND  deleted_at    IS NULL
RETURNING id, deleted_at
