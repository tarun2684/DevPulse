-- insert_kudos.sql
-- Inserts a kudos row.  ON CONFLICT DO NOTHING on the dedup index makes this
-- idempotent: a giver can only kudos the same PR/commit once.
-- Returns the id of the inserted row (or nothing on conflict).
--
-- $1  workspace_id         UUID
-- $2  from_membership_id   UUID
-- $3  to_membership_id     UUID
-- $4  target_kind          TEXT  ('pr' | 'commit')
-- $5  target_ref           TEXT  (PR or commit UUID)
-- $6  message              TEXT | NULL

INSERT INTO kudos (
  workspace_id,
  from_membership_id,
  to_membership_id,
  target_kind,
  target_ref,
  message
)
VALUES ($1, $2, $3, $4, $5, $6)
ON CONFLICT (from_membership_id, target_kind, target_ref)
  DO NOTHING
RETURNING id, created_at;
