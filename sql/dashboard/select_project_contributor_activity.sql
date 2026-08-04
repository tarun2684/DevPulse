/* @name SelectProjectContributorActivity */
/*
 * select_project_contributor_activity.sql
 * PRD §7.4 — Project KPI Dashboard: contributor activity chart data.
 *
 * Returns per-membership, per-day commit counts for the project over
 * [date_from, date_to].  Only days where the member had at least one commit
 * on a repo belonging to this project are returned (no zero-fill here —
 * the service zero-fills when building the stacked chart, and sparse data
 * avoids transferring large zero-padded matrices).
 *
 * Source: dev_daily_aggregates joined to the project's repositories via
 * project_repos + commits (inner join to scope to project repos).  This is
 * the only permissible cross-table read for contributor-level data in the
 * Project KPIs context (Rules §10.3 — project_aggregates doesn't store
 * per-contributor per-day commit counts; dev_daily_aggregates are pre-computed
 * aggregates, not raw_events).
 *
 * Consent is NOT applied here.  The repository returns all contributors;
 * the service applies ConsentGuard.buildDecisionMap() and rolls non-consented
 * contributors into the "Other contributors" band.
 *
 * EXPLAIN baseline: Index Scan on dev_daily_aggregates(workspace_id, date) +
 * Nested-loop join to project_repos. < 5 ms for 90-day range, 20 contributors.
 *
 * @param $1::uuid  workspace_id
 * @param $2::uuid  project_id
 * @param $3::date  date_from
 * @param $4::date  date_to
 */
WITH project_repo_ids AS (
  SELECT repository_id FROM project_repos WHERE project_id = $2::uuid
),
project_member_activity AS (
  -- Commits by membership in this project's repos on each day, scoped to the
  -- dev_daily_aggregates rows whose date falls in range.  We cross-check that
  -- the member actually had commits in this project's repos (not just globally)
  -- by counting commits through project_repos.
  SELECT
    dda.membership_id,
    dda.date,
    COUNT(c.id)::int                          AS commit_count,
    COALESCE(SUM(c.lines_added + c.lines_removed), 0)::int AS lines_changed
  FROM dev_daily_aggregates dda
  JOIN commits c
    ON c.workspace_id          = dda.workspace_id
   AND c.author_membership_id  = dda.membership_id
   AND c.repository_id IN (SELECT repository_id FROM project_repo_ids)
   AND (c.committed_at)::date  = dda.date
  WHERE dda.workspace_id = $1::uuid
    AND dda.date BETWEEN $3::date AND $4::date
  GROUP BY dda.membership_id, dda.date
)
SELECT
  membership_id,
  date::text,
  commit_count,
  lines_changed
FROM project_member_activity
WHERE commit_count > 0
ORDER BY date ASC, membership_id ASC;
