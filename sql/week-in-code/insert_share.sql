-- Module 9.2: Insert a new share record after the image has been uploaded.
-- $1 membership_id        UUID
-- $2 week_start           DATE
-- $3 object_key           TEXT   e.g. 'shares/<membership_id>/<share_id>.png'
-- $4 signed_url           TEXT
-- $5 signed_url_expires_at TIMESTAMPTZ
INSERT INTO week_in_code_shares (
  membership_id,
  week_start,
  object_key,
  signed_url,
  signed_url_expires_at
)
VALUES ($1, $2, $3, $4, $5)
RETURNING
  id,
  membership_id,
  week_start,
  object_key,
  signed_url,
  signed_url_expires_at,
  created_at;
