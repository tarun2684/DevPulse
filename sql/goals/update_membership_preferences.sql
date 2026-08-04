-- update_membership_preferences.sql
-- Updates developer-controlled preference flags on memberships.
-- Used by PATCH /me/preferences.
--
-- $1  membership_id           UUID
-- $2  ai_encouragement_opt_in BOOLEAN

UPDATE memberships
SET
  ai_encouragement_opt_in = $2::boolean,
  updated_at              = now()
WHERE  id = $1::uuid
RETURNING id AS membership_id, ai_encouragement_opt_in;
