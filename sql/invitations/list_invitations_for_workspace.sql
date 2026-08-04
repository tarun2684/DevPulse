/* @name ListInvitationsForWorkspace */
-- Returns all invitations for a workspace, ordered newest first.
-- Admin uses this to see pending invitations and their status.
-- Cursor-based pagination: pass NULL for first_page to get the first page.
--
-- Parameters:
--   $1  workspace_id   UUID
--   $2  cursor_created TIMESTAMPTZ | NULL  (last seen created_at for pagination)
--   $3  cursor_id      UUID        | NULL  (last seen id, tiebreaker)
--   $4  page_size      INTEGER     (max 100 per Rules §5.3.3)
SELECT
  i.id,
  i.workspace_id,
  i.email,
  i.role,
  i.expires_at,
  i.accepted_at,
  i.revoked_at,
  i.resent_at,
  i.resent_count,
  i.created_by,
  i.created_at,
  -- Derived status for convenience (application can also compute this)
  CASE
    WHEN i.accepted_at IS NOT NULL  THEN 'accepted'
    WHEN i.revoked_at  IS NOT NULL  THEN 'revoked'
    WHEN i.expires_at  < now()      THEN 'expired'
    ELSE                                 'pending'
  END AS derived_status
FROM invitations i
WHERE i.workspace_id = $1::uuid
  AND (
    $2::timestamptz IS NULL
    OR (i.created_at, i.id) < ($2::timestamptz, $3::uuid)
  )
ORDER BY i.created_at DESC, i.id DESC
LIMIT LEAST($4::integer, 100);
