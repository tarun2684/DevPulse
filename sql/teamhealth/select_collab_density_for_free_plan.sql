-- Module 15.2 — Collaboration Graph: Free-plan density fallback.
--
-- Returns the most-recent collaboration_density value from team_aggregates
-- for the workspace.  Used when the workspace is on the Free plan and the
-- full directed graph is not available.
--
-- collaboration_density (Module 3.5) = count of distinct (reviewer, author)
-- cross-member pairs in the period — already a scalar, so no computation
-- needed here beyond a simple SELECT.
--
-- Parameters:
--   $1 uuid   workspace_id
--   $2 date   from_date  (inclusive)
--   $3 date   to_date    (inclusive)

SELECT
  AVG(collaboration_density)::REAL  AS avg_collaboration_density,
  COUNT(*)::INTEGER                 AS weeks_in_range
FROM team_aggregates
WHERE workspace_id  = $1::uuid
  AND period_type   = 'weekly'
  AND period_start >= $2::date
  AND period_start <= $3::date;
