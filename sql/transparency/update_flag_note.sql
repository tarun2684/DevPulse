-- Updates body and/or shared_with_manager on a non-deleted flag note.
-- Only updates fields that are explicitly provided (COALESCE pattern).
-- $1 note_id              uuid
-- $2 membership_id        uuid
-- $3 body                 text | null   (null = keep existing)
-- $4 shared_with_manager  boolean | null (null = keep existing)
UPDATE flag_notes
SET
  body                = COALESCE($3::text,    body),
  shared_with_manager = COALESCE($4::boolean, shared_with_manager),
  updated_at          = now()
WHERE  id            = $1::uuid
  AND  membership_id = $2::uuid
  AND  deleted_at    IS NULL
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
