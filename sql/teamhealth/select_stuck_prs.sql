-- Module 15.3 — Bottleneck Detection: workflow_stuck_prs
--
-- Returns the count of open PRs that have been open for more than
-- $2 hours (threshold passed as parameter, default use-case: 72h),
-- and the total count of open PRs in the workspace as of now.
-- Ratio = stuck / total; a workspace with zero open PRs returns
-- total_open = 0 so the caller must guard against division by zero.
--
-- Parameters:
--   $1 uuid        workspace_id
--   $2 integer     stale_threshold_hours  (e.g. 72)

SELECT
  COUNT(*) FILTER (
    WHERE opened_at <= now() - ($2::integer * INTERVAL '1 hour')
  )::INTEGER                AS stuck_count,
  COUNT(*)::INTEGER         AS total_open
FROM pull_requests
WHERE workspace_id = $1::uuid
  AND state        = 'open';
