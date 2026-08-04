-- Module 15.2 — Collaboration Graph: fetch pre-computed edges for a date range.
--
-- Returns all collaboration_edges rows for the workspace between period_start
-- $2 (inclusive) and $3 (inclusive), ordered by period_start ASC so the
-- service can fold multiple weeks into one aggregate when from≠to.
--
-- Also joins memberships → users to retrieve full_name for the consent
-- projection layer (the service applies ConsentGuard after receiving rows).
-- full_name is returned raw here; masking is the service's responsibility
-- (Rules §4.10.1 compute/read split).
--
-- Parameters:
--   $1 uuid   workspace_id
--   $2 date   from_period_start  (inclusive Monday date)
--   $3 date   to_period_start    (inclusive Monday date)

SELECT
  ce.reviewer_membership_id::text               AS reviewer_membership_id,
  ce.author_membership_id::text                 AS author_membership_id,
  SUM(ce.review_count)::INTEGER                 AS review_count,
  -- Weighted mean of avg_review_response_seconds across all weeks in range.
  -- NULLs excluded; if all are NULL returns NULL.
  (
    SUM(ce.avg_review_response_seconds::bigint * ce.review_count)
    FILTER (WHERE ce.avg_review_response_seconds IS NOT NULL)
    /
    NULLIF(
      SUM(ce.review_count) FILTER (WHERE ce.avg_review_response_seconds IS NOT NULL),
      0
    )
  )::INTEGER                                    AS avg_review_response_seconds,
  ru.full_name                                  AS reviewer_full_name,
  au.full_name                                  AS author_full_name
FROM collaboration_edges ce
JOIN memberships rm ON rm.id = ce.reviewer_membership_id
JOIN users       ru ON ru.id = rm.user_id
JOIN memberships am ON am.id = ce.author_membership_id
JOIN users       au ON au.id = am.user_id
WHERE ce.workspace_id  = $1::uuid
  AND ce.period_start >= $2::date
  AND ce.period_start <= $3::date
GROUP BY
  ce.reviewer_membership_id,
  ce.author_membership_id,
  ru.full_name,
  au.full_name
ORDER BY review_count DESC;
