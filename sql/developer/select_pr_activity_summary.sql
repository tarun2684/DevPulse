-- select_pr_activity_summary.sql
--
-- Aggregates PR, review, and comment activity over the requested range
-- for the PR activity summary card (PRD §9.1).
--
-- Parameters:
--   $1 :: uuid — membership_id
--   $2 :: date — range_from (inclusive)
--   $3 :: date — range_to   (inclusive)
--
-- Rules §5.2.1 — positional bindings only.
-- Rules §5.2.7 — single aggregate query.

SELECT
  COALESCE(SUM(prs_opened),        0) AS prs_opened,
  COALESCE(SUM(prs_merged),        0) AS prs_merged,
  COALESCE(SUM(reviews_submitted), 0) AS prs_reviewed,
  COALESCE(SUM(comments_made),     0) AS comments_made
FROM dev_daily_aggregates
WHERE membership_id = $1::uuid
  AND date BETWEEN $2::date AND $3::date
