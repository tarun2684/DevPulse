-- Mark a push token revoked after a token-invalid FCM response.
-- Scoped to (id, user_id) so a rogue worker cannot revoke another user's token.
-- $1 id       uuid
-- $2 user_id  uuid
UPDATE push_tokens
SET revoked_at = now()
WHERE id      = $1::uuid
  AND user_id = $2::uuid
  AND revoked_at IS NULL
RETURNING
  id, user_id, platform, token, device_label,
  created_at, last_used_at, revoked_at;
