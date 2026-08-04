-- select_kudos_given.sql
-- Returns kudos sent by a membership, newest first.
-- Used by GET /api/v1/me/kudos (given array).
-- Includes receiver name + avatar even when receiver status is 'removed'.
--
-- $1  from_membership_id   UUID  (resolved from session)
-- $2  workspace_id         UUID
-- $3  limit                INT
-- $4  offset               INT

SELECT
  k.id,
  k.to_membership_id,
  recv_u.display_name   AS to_display_name,
  recv_u.avatar_url     AS to_avatar_url,
  k.target_kind,
  k.target_ref,
  k.message,
  k.created_at
FROM   kudos k
JOIN   memberships recv_m ON recv_m.id = k.to_membership_id
JOIN   users       recv_u ON recv_u.id = recv_m.user_id
WHERE  k.from_membership_id = $1
  AND  k.workspace_id       = $2
ORDER  BY k.created_at DESC
LIMIT  $3
OFFSET $4;
