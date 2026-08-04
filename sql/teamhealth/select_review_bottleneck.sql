-- Module 15.3 — Bottleneck Detection: review_bottleneck
--
-- Finds the membership_id of the reviewer who reviewed the most PRs
-- in the trailing $2-day window, along with that reviewer's review count
-- and the total number of reviewed PRs in the workspace during that window.
--
-- A "review" is one row in pull_request_reviews (one review event per
-- membership per PR — already deduplicated by Module 2.2).
-- total_reviewed = distinct PRs that received ANY review in the window.
-- top_reviewer_count = how many distinct PRs that membership reviewed.
-- review_ratio = top_reviewer_count / total_reviewed.
--
-- Returns 0 rows when the workspace had no reviewed PRs in the window.
--
-- Parameters:
--   $1 uuid        workspace_id
--   $2 integer     window_days  (e.g. 7)

SELECT
  prr.reviewer_membership_id::text          AS reviewer_membership_id,
  COUNT(DISTINCT prr.pull_request_id)::INTEGER  AS top_reviewer_count,
  totals.total_reviewed
FROM pull_request_reviews prr
CROSS JOIN (
  SELECT COUNT(DISTINCT pull_request_id)::INTEGER AS total_reviewed
  FROM   pull_request_reviews
  WHERE  workspace_id = $1::uuid
    AND  reviewed_at >= now() - ($2::integer * INTERVAL '1 day')
) totals
WHERE prr.workspace_id = $1::uuid
  AND prr.reviewed_at >= now() - ($2::integer * INTERVAL '1 day')
  AND totals.total_reviewed > 0
GROUP BY prr.reviewer_membership_id, totals.total_reviewed
ORDER BY top_reviewer_count DESC
LIMIT 1;
