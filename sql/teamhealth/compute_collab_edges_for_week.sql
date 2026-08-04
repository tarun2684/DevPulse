-- Module 15.2 — Collaboration Graph: compute raw edges from pr_reviews for one week.
--
-- Called by the teamhealth.collab.compute BullMQ worker.
-- Returns one row per (reviewer_membership_id, author_membership_id) pair
-- with the review count and weighted avg response time.
--
-- The WHERE clause mirrors the PRD §15.2 worker spec exactly:
--   submitted_at >= $2::date AND submitted_at < ($2::date + INTERVAL '7 days')
--   reviewer_membership_id IS NOT NULL
--   pull_requests.author_membership_id IS NOT NULL
--   reviewer != author
--
-- Parameters:
--   $1 uuid   workspace_id
--   $2 date   period_start  (Monday of the ISO week, workspace-local)

SELECT
  r.reviewer_membership_id::text                        AS reviewer_membership_id,
  p.author_membership_id::text                          AS author_membership_id,
  COUNT(*)::INTEGER                                     AS review_count,
  AVG(
    EXTRACT(EPOCH FROM (r.submitted_at - p.opened_at))
  )::INTEGER                                            AS avg_review_response_seconds
FROM pr_reviews r
JOIN pull_requests p ON p.id = r.pr_id
WHERE p.workspace_id              = $1::uuid
  AND r.submitted_at             >= $2::date
  AND r.submitted_at              < ($2::date + INTERVAL '7 days')
  AND r.reviewer_membership_id   IS NOT NULL
  AND p.author_membership_id     IS NOT NULL
  AND r.reviewer_membership_id  != p.author_membership_id
GROUP BY r.reviewer_membership_id, p.author_membership_id;
