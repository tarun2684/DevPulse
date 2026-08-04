/* @name SelectProjectOpenPrs */
/*
 * select_project_open_prs.sql
 * PRD §7.4 — Project KPI Dashboard: open PR aging list.
 *
 * Returns all currently open PRs for the project's repositories, with their
 * age in days (from opened_at to now()), sorted by age descending.
 * Capped at 100 rows (Rules §5.3.3).
 *
 * pull_requests is a first-class table, NOT raw_events/normalized_events, so
 * reading it live at request time for "currently open" state is correct —
 * pre-computed oldest_open_pr_age_days in project_aggregates only tracks the
 * single oldest PR; this query surfaces the full live list.
 *
 * author_membership_id is returned raw — the service applies ConsentGuard per
 * author to decide whether to show or redact the author name.
 *
 * EXPLAIN baseline: Index Scan on pull_requests(repository_id, state) for each
 * project repo. Nested loop through project_repos. < 3 ms for 20 open PRs.
 *
 * @param $1::uuid  workspace_id
 * @param $2::uuid  project_id
 */
WITH project_repo_ids AS (
  SELECT repository_id FROM project_repos WHERE project_id = $2::uuid
)
SELECT
  p.id,
  p.title,
  p.repository_id,
  p.author_membership_id,
  p.opened_at,
  EXTRACT(EPOCH FROM (now() - p.opened_at)) / 86400.0  AS age_days
FROM pull_requests p
JOIN project_repo_ids pri ON pri.repository_id = p.repository_id
WHERE p.workspace_id = $1::uuid
  AND p.state        = 'open'
ORDER BY age_days DESC
LIMIT 100;
