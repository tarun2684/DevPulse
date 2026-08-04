/* @name FindUserMemberships */
-- Returns all active workspace memberships for a user, ordered by workspace
-- creation date.  Used in the GET /auth/me response to give the client the
-- user's workspace list and roles without a second round-trip.
--
-- Excludes removed memberships and soft-deleted workspaces.
--
-- Parameters:
--   $1  user_id  UUID
SELECT
  m.id            AS membership_id,
  m.workspace_id,
  m.role,
  w.name          AS workspace_name,
  w.slug          AS workspace_slug,
  w.logo_url      AS workspace_logo_url,
  w.timezone      AS workspace_timezone
FROM memberships m
INNER JOIN workspaces w
  ON  w.id         = m.workspace_id
  AND w.deleted_at IS NULL
WHERE m.user_id = $1::uuid
  AND m.status  = 'active'
ORDER BY w.created_at ASC;
