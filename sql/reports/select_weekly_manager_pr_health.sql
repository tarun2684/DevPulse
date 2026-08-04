-- select_weekly_manager_pr_health.sql
--
-- Computes the PR health payload for the weekly_manager_pr_health section
-- (Module 6.2 PRD §6.2 pr_health).
--
-- Returns one row per workspace with:
--   avg_cycle_time_seconds_this_week  — avg cycle_time_seconds of PRs merged
--                                       in [week_start, digest_date]
--   avg_cycle_time_seconds_prev_week  — same for the prior 7-day window
--   oldest_open_pr_age_days           — EXTRACT(days) since oldest currently-open PR
--   oldest_open_pr_project_name       — project name of that PR (never the author)
--   oldest_open_pr_id                 — internal UUID (not exposed to client)
--   reviews_given                     — total distinct reviewer+PR pairs in the week
--   prs_opened_this_week              — PRs opened in [week_start, digest_date]
--   review_participation_rate         — reviews_given / prs_opened_this_week (NULL if 0)
--
-- Parameters:
--   $1  workspace_id  UUID
--   $2  week_start    DATE   (Monday of current week)
--   $3  digest_date   DATE   (Friday or configured digest day)
--   $4  prev_start    DATE   (Monday of prior week = week_start - 7)
--   $5  prev_end      DATE   (day before week_start - 1)
--   $6  timezone      TEXT   (IANA, e.g. 'America/New_York')

WITH

-- PRs merged this week
merged_this AS (
  SELECT AVG(p.cycle_time_seconds)::int AS avg_cycle_seconds
  FROM pull_requests p
  WHERE p.workspace_id = $1::uuid
    AND p.merged_at IS NOT NULL
    AND (p.merged_at AT TIME ZONE $6::text)::date BETWEEN $2::date AND $3::date
),

-- PRs merged prior week
merged_prev AS (
  SELECT AVG(p.cycle_time_seconds)::int AS avg_cycle_seconds
  FROM pull_requests p
  WHERE p.workspace_id = $1::uuid
    AND p.merged_at IS NOT NULL
    AND (p.merged_at AT TIME ZONE $6::text)::date BETWEEN $4::date AND $5::date
),

-- Oldest currently-open PR and its project (first project_repos match, deterministic)
oldest_open AS (
  SELECT
    p.id                                                             AS pr_id,
    EXTRACT(DAY FROM (now() - p.opened_at))::int                    AS age_days,
    proj.name                                                        AS project_name
  FROM pull_requests p
  LEFT JOIN project_repos pr_link ON pr_link.repository_id = p.repository_id
  LEFT JOIN projects proj          ON proj.id = pr_link.project_id
  WHERE p.workspace_id = $1::uuid
    AND p.state = 'open'
  ORDER BY p.opened_at ASC
  LIMIT 1
),

-- Review activity this week: distinct (reviewer, pr_id) pairs
reviews_this AS (
  SELECT COUNT(DISTINCT (r.reviewer_membership_id, r.pr_id))::int AS reviews_given
  FROM pr_reviews r
  WHERE r.workspace_id = $1::uuid
    AND (r.submitted_at AT TIME ZONE $6::text)::date BETWEEN $2::date AND $3::date
),

-- PRs opened this week
opened_this AS (
  SELECT COUNT(*)::int AS prs_opened
  FROM pull_requests p
  WHERE p.workspace_id = $1::uuid
    AND (p.opened_at AT TIME ZONE $6::text)::date BETWEEN $2::date AND $3::date
)

SELECT
  mt.avg_cycle_seconds                                           AS avg_cycle_time_seconds_this_week,
  mp.avg_cycle_seconds                                           AS avg_cycle_time_seconds_prev_week,
  oo.age_days                                                    AS oldest_open_pr_age_days,
  oo.project_name                                                AS oldest_open_pr_project_name,
  oo.pr_id                                                       AS oldest_open_pr_id,
  rt.reviews_given,
  ot.prs_opened                                                  AS prs_opened_this_week,
  CASE
    WHEN ot.prs_opened = 0 THEN NULL
    ELSE rt.reviews_given::real / ot.prs_opened::real
  END                                                            AS review_participation_rate
FROM
  merged_this  mt,
  merged_prev  mp,
  reviews_this rt,
  opened_this  ot
LEFT JOIN oldest_open oo ON true
