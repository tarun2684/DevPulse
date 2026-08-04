-- Module 9.2: Get the most recent share image for the developer's current week.
-- $1 membership_id UUID
-- $2 week_start    DATE  (ISO Monday of the current week)
SELECT
  wics.id,
  wics.signed_url,
  wics.signed_url_expires_at,
  wics.created_at
FROM week_in_code_shares wics
WHERE wics.membership_id = $1
  AND wics.week_start    = $2
ORDER BY wics.created_at DESC
LIMIT 1;
