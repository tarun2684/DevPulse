-- All non-revoked push tokens for a user, newest first.
-- deliver.push uses this to fan out to all registered devices.
-- $1 user_id  uuid
SELECT
  id, user_id, platform, token, device_label,
  created_at, last_used_at, revoked_at
FROM push_tokens
WHERE user_id    = $1::uuid
  AND revoked_at IS NULL
ORDER BY created_at DESC;
