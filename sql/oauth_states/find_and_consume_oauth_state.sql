/* @name FindAndConsumeOauthState */
-- Atomically looks up and marks an OAuth state as consumed.
-- Returns NULL when:
--   - state string not found
--   - already consumed (consumed_at IS NOT NULL) — replay attack
--   - expired (expires_at < now())
-- All three cases are treated as OAUTH_STATE_INVALID.
--
-- The UPDATE + RETURNING pattern is a single atomic operation; no separate
-- SELECT is needed and there is no TOCTOU race (Rules §5.2.5 pattern).
--
-- Parameters:
--   $1  state  TEXT
UPDATE oauth_states
SET consumed_at = now()
WHERE state       = $1::text
  AND consumed_at IS NULL
  AND expires_at  > now()
RETURNING
  id,
  state,
  workspace_id,
  platform,
  scope,
  initiated_by,
  integration_id,
  redirect_to,
  expires_at,
  created_at;
