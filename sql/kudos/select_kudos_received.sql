-- select_kudos_received.sql
-- Returns kudos received by a membership, newest first.
-- Used by GET /api/v1/me/kudos (received array).
-- Includes giver name + avatar (from memberships join) even when giver's
-- membership status is 'removed' (past kudos remain visible per PRD §9.5).
--
-- $1  to_membership_id   UUID  (resolved from session)
-- $2  workspace_id       UUID
-- $3  limit              INT   (page size, e.g. 50)
-- $4  offset             INT   (for cursor-based paging)

SELECT
  k.id,
  k.from_membership_id,
  giver_u.display_name  AS from_display_name,
  giver_u.avatar_url    AS from_avatar_url,
  k.target_kind,
  k.target_ref,
  k.message,
  k.created_at
FROM   kudos k
JOIN   memberships giver_m ON giver_m.id = k.from_membership_id
JOIN   users       giver_u ON giver_u.id = giver_m.user_id
WHERE  k.to_membership_id = $1
  AND  k.workspace_id     = $2
ORDER  BY k.created_at DESC
LIMIT  $3
OFFSET $4;
