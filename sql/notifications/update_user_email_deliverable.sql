-- Set the email_deliverable flag on a user.
-- Called with FALSE on hard bounce; support calls with TRUE to re-enable.
-- $1 user_id        uuid
-- $2 deliverable    boolean
UPDATE users
SET email_deliverable = $2::boolean
WHERE id = $1::uuid;
