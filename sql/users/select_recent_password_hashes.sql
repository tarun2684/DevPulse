/* @name SelectRecentPasswordHashes */
-- Returns the most recent N password hashes for a user.
-- Used by the password-change flow to enforce the last-5-reuse rule
-- (Rules §11.3.2) before any DB write occurs.
--
-- The service fetches LIMIT 10 and checks the most recent 5 via Argon2id
-- verify.  Fetching 10 ensures the oldest-of-5 is not just beyond the cursor
-- after concurrent changes.
--
-- Parameters:
--   $1  user_id  UUID
--   $2  limit    INTEGER  (pass 10 from application)
SELECT
  hash,
  created_at
FROM password_history
WHERE user_id = $1::uuid
ORDER BY created_at DESC
LIMIT $2::integer;
