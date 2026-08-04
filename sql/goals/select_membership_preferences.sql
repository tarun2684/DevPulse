-- select_membership_preferences.sql
-- Reads developer-controlled preference flags from the caller's membership.
-- Used by GET /me/preferences and PATCH /me/preferences.
--
-- $1  user_id       UUID
-- $2  workspace_id  UUID

SELECT
  m.id                        AS membership_id,
  m.ai_encouragement_opt_in
FROM   memberships m
WHERE  m.user_id      = $1::uuid
  AND  m.workspace_id = $2::uuid
  AND  m.status       = 'active'
  AND  m.deleted_at   IS NULL
LIMIT 1;
