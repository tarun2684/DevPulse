-- Delete one push token, scoped to the owning user (Rules §8.1.5 — prevents
-- one user deleting another user's device token). Returns the deleted row
-- so the service can confirm it existed; returns no rows if not found or
-- ownership mismatch (treated as 404 at service layer).
--
-- $1::uuid = id        (push_tokens.id)
-- $2::uuid = user_id   (ownership guard)

DELETE FROM push_tokens
WHERE id      = $1::uuid
  AND user_id = $2::uuid
RETURNING id, user_id, platform, token, device_label, created_at, last_used_at;
