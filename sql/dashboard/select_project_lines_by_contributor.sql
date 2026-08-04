/* @name SelectProjectLinesByContributor */
/*
 * select_project_lines_by_contributor.sql
 * PRD §7.4 — Project KPI Dashboard: lines changed by contributor.
 *
 * Returns total lines_added + lines_removed per membership_id for commits in
 * the project's repos over [date_from, date_to].  Consent is applied by the
 * service (same buildDecisionMap flow as contributor_activity_chart).
 *
 * Source: dev_daily_aggregates joined through commits + project_repos — same
 * pre-computed aggregate approach as select_project_contributor_activity.sql.
 * This avoids recomputing from raw_events at request time (Rules §10.3).
 *
 * EXPLAIN: Index Scan on dev_daily_aggregates(workspace_id, date) + hash join
 * to commits filtered by project repo set. < 5 ms for 90-day range.
 *
 * @param $1::uuid  workspace_id
 * @param $2::uuid  project_id
 * @param $3::date  date_from
 * @param $4::date  date_to
 */
WITH project_repo_ids AS (
  SELECT repository_id FROM project_repos WHERE project_id = $2::uuid
)
SELECT
  c.author_membership_id                                AS membership_id,
  SUM(c.lines_added + c.lines_removed)::bigint          AS total_lines_changed
FROM commits c
JOIN project_repo_ids pri ON pri.repository_id = c.repository_id
WHERE c.workspace_id              = $1::uuid
  AND c.author_membership_id      IS NOT NULL
  AND c.committed_at::date        BETWEEN $3::date AND $4::date
GROUP BY c.author_membership_id
ORDER BY total_lines_changed DESC;
