/* @name InsertSession */
-- Creates a new session row.
-- The raw session token is NEVER stored — only its SHA-256 hex hash
-- (Rules §11.3.4).  The raw token is returned to the caller and placed
-- in an httpOnly cookie (web) or the response body (mobile).
--
-- expires_at is computed by the application:
--   default  → now() + 7 days
--   remember_me → now() + 30 days
--
-- Parameters:
--   $1  user_id       UUID
--   $2  token_hash    TEXT   (SHA-256 hex of the raw token)
--   $3  expires_at    TIMESTAMPTZ
--   $4  device_label  TEXT | NULL
--   $5  ip            TEXT | NULL   (cast to INET by Postgres)
--   $6  user_agent    TEXT | NULL
INSERT INTO sessions (
  user_id,
  token_hash,
  expires_at,
  device_label,
  ip,
  user_agent
)
VALUES (
  $1::uuid,
  $2::text,
  $3::timestamptz,
  $4::text,
  $5::inet,
  $6::text
)
RETURNING id, user_id, expires_at, created_at;
