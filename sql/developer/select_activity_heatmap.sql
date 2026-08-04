-- select_activity_heatmap.sql
--
-- Returns per-day commit counts for the 90-day GitHub-style activity heatmap
-- (PRD §9.1). Only days with activity are returned — the service layer fills
-- in zero-count days to guarantee exactly 90 entries in the response.
--
-- The range is always fixed at 90 calendar days ending on $2 (today in the
-- workspace timezone), regardless of the ?range query parameter.  PRD §9.1
-- specifies the heatmap as "last 90 days" unconditionally.
--
-- Parameters:
--   $1 :: uuid — membership_id
--   $2 :: date — as_of_date (workspace-local today; upper bound inclusive)
--
-- Rules §5.2.1 — positional bindings only.
-- Rules §5.2.6 — explicit column list.
-- Rules §10.2 — single query, no N+1.

SELECT
  date,
  total_commits AS commit_count
FROM dev_daily_aggregates
WHERE membership_id = $1::uuid
  AND date BETWEEN ($2::date - INTERVAL '89 days')::date AND $2::date
  AND total_commits > 0
ORDER BY date ASC
