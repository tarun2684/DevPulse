/* @name CountCommittedSeats */
-- Returns the total number of "committed" seats in a workspace:
--   active members  +  pending (non-expired, non-revoked) invitations
--
-- "Committed" means the seat is either filled (active member) or reserved
-- (pending invitation).  Used for plan-limit enforcement BEFORE creating
-- a new invitation so the workspace can never over-invite beyond its plan.
--
-- Parameters:
--   $1  workspace_id  UUID
SELECT (
  SELECT COUNT(*)::integer
  FROM memberships
  WHERE workspace_id = $1::uuid
    AND status       = 'active'
) + (
  SELECT COUNT(*)::integer
  FROM invitations
  WHERE workspace_id = $1::uuid
    AND accepted_at  IS NULL
    AND revoked_at   IS NULL
    -- Expired invitations don't hold a seat (they will not be accepted)
    AND expires_at   > now()
) AS committed_seats;
