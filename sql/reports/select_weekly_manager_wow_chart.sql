-- select_weekly_manager_wow_chart.sql
--
-- Returns daily commit counts and PR-merged counts for the current week
-- and the prior week side-by-side, for rendering the week-over-week
-- comparison chart (Module 6.2 PRD §6.2 week_over_week_comparison_chart).
--
-- All data is team-level — no developer identity. ConsentGuard does not apply.
--
-- Output: one row per calendar date in [week_start, digest_date] (current week)
-- UNION ALL one row per parallel date in the prior week.
--
-- Columns:
--   week         TEXT  — 'current' | 'prior'
--   date         TEXT  — 'YYYY-MM-DD' in workspace local time
--   commits      INT   — total commits on that date
--   prs_merged   INT   — PRs merged on that date
--
-- Parameters:
--   $1  workspace_id  UUID
--   $2  week_start    DATE  (Monday of current week)
--   $3  digest_date   DATE  (Friday or configured digest day)
--   $4  prev_start    DATE  (week_start - 7)
--   $5  prev_end      DATE  (digest_date - 7)
--   $6  timezone      TEXT  (IANA)

-- Current week: one row per day
SELECT
  'current'                                                           AS week,
  (c.committed_at AT TIME ZONE $6::text)::date::text                 AS date,
  COUNT(*)::int                                                       AS commits,
  0::int                                                              AS prs_merged
FROM commits c
WHERE c.workspace_id = $1::uuid
  AND (c.committed_at AT TIME ZONE $6::text)::date BETWEEN $2::date AND $3::date
GROUP BY (c.committed_at AT TIME ZONE $6::text)::date

UNION ALL

SELECT
  'current',
  (p.merged_at AT TIME ZONE $6::text)::date::text,
  0,
  COUNT(*)::int
FROM pull_requests p
WHERE p.workspace_id = $1::uuid
  AND p.merged_at IS NOT NULL
  AND (p.merged_at AT TIME ZONE $6::text)::date BETWEEN $2::date AND $3::date
GROUP BY (p.merged_at AT TIME ZONE $6::text)::date

UNION ALL

-- Prior week: one row per day
SELECT
  'prior',
  (c.committed_at AT TIME ZONE $6::text)::date::text,
  COUNT(*)::int,
  0
FROM commits c
WHERE c.workspace_id = $1::uuid
  AND (c.committed_at AT TIME ZONE $6::text)::date BETWEEN $4::date AND $5::date
GROUP BY (c.committed_at AT TIME ZONE $6::text)::date

UNION ALL

SELECT
  'prior',
  (p.merged_at AT TIME ZONE $6::text)::date::text,
  0,
  COUNT(*)::int
FROM pull_requests p
WHERE p.workspace_id = $1::uuid
  AND p.merged_at IS NOT NULL
  AND (p.merged_at AT TIME ZONE $6::text)::date BETWEEN $4::date AND $5::date
GROUP BY (p.merged_at AT TIME ZONE $6::text)::date

ORDER BY week, date
