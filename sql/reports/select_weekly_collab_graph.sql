-- select_weekly_collab_graph.sql
-- Returns reviewer → PR-author pairs and review counts for a given workspace week.
-- Used by the team heartbeat builder to construct the collaboration graph (PRD §6.4).
--
-- Parameters:
--   $1 :: uuid   — workspace_id
--   $2 :: date   — week_start  (inclusive, e.g. 2026-06-09)
--   $3 :: date   — digest_date (inclusive, e.g. 2026-06-13, the Friday)
--
-- Returns one row per (reviewer_membership_id, author_membership_id) pair,
-- ordered by review_count DESC. Both columns are non-null (resolved identities only).

SELECT
  r.reviewer_membership_id,
  pr.author_membership_id,
  COUNT(*)::int AS review_count
FROM pr_reviews r
JOIN pull_requests pr
  ON pr.id = r.pr_id
WHERE
  r.workspace_id         = $1::uuid
  AND r.reviewer_membership_id IS NOT NULL
  AND pr.author_membership_id  IS NOT NULL
  -- exclude self-reviews
  AND r.reviewer_membership_id <> pr.author_membership_id
  AND r.submitted_at >= $2::date
  AND r.submitted_at <  ($3::date + INTERVAL '1 day')
GROUP BY
  r.reviewer_membership_id,
  pr.author_membership_id
ORDER BY
  review_count DESC;
