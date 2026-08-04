/* @name InsertPasswordHistory */
-- Appends the new hash to the password history for reuse prevention.
-- Called immediately after update_user_password.sql in the same transaction.
--
-- The history table is unbounded; a maintenance job (or the service layer)
-- trims it to keep only the last N rows.  The application checks the last 5
-- hashes for reuse (Rules §11.3.2) and retains the last 10 rows maximum.
--
-- Parameters:
--   $1  user_id  UUID
--   $2  hash     TEXT  (Argon2id hash — same value written to users.password_hash)
INSERT INTO password_history (user_id, hash)
VALUES ($1::uuid, $2::text)
RETURNING id, user_id, created_at;
