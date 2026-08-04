/* @name TouchSession */
-- Updates last_active on a session to reflect recent activity.
-- Called by AuthGuard on every authenticated request (debounced to avoid
-- one write per request — the application only writes when last_active is
-- more than 5 minutes old, controlled in the service layer).
--
-- Parameters:
--   $1  session_id  UUID
UPDATE sessions
SET last_active = now()
WHERE id         = $1::uuid
  AND revoked_at IS NULL
RETURNING id, last_active;
