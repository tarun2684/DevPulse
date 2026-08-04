-- Module 9.2: Count how many share images this developer has generated today.
-- Used for rate limiting (5 per day per user — PRD §9.2).
-- $1 membership_id UUID
-- $2 today         DATE  (current UTC date, supplied by the service layer)
SELECT COUNT(*)::INT AS share_count
FROM week_in_code_shares
WHERE membership_id = $1
  AND created_at >= $2::timestamptz
  AND created_at <  ($2::date + INTERVAL '1 day')::timestamptz;
