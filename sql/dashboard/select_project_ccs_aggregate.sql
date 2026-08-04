/* @name SelectProjectCcsAggregate */
/*
 * select_project_ccs_aggregate.sql
 * PRD §7.4 — Project KPI Dashboard: project Commit Context Score aggregate.
 *
 * Returns the anonymous average of the most recent CCS score for each
 * developer who:
 *   (a) contributed at least one commit to this project's repos in the range,
 *   (b) has a commit_context_scores row with active_days_in_window >= 3 and
 *       a score date within [date_from, date_to].
 *
 * This is a team-level anonymous metric — no individual attribution.
 * ConsentGuard is NOT required (PRD §4.3, same as team-level CCS in §7.2).
 *
 * EXPLAIN: Index Scan on commit_context_scores(workspace_id, date) + DISTINCT ON
 * sort. < 3 ms for 20-contributor project.
 *
 * @param $1::uuid  workspace_id
 * @param $2::uuid  project_id
 * @param $3::date  date_from
 * @param $4::date  date_to
 */
WITH project_contributors AS (
  SELECT DISTINCT c.author_membership_id AS membership_id
  FROM commits c
  JOIN project_repos pr ON pr.repository_id = c.repository_id
  WHERE pr.project_id              = $2::uuid
    AND c.workspace_id             = $1::uuid
    AND c.author_membership_id     IS NOT NULL
    AND c.committed_at::date       BETWEEN $3::date AND $4::date
),
latest_score_per_dev AS (
  SELECT DISTINCT ON (ccs.membership_id)
    ccs.membership_id,
    ccs.score
  FROM commit_context_scores ccs
  JOIN project_contributors pc ON pc.membership_id = ccs.membership_id
  WHERE ccs.workspace_id           = $1::uuid
    AND ccs.date                   BETWEEN $3::date AND $4::date
    AND ccs.score                  IS NOT NULL
    AND ccs.active_days_in_window  >= 3
  ORDER BY ccs.membership_id, ccs.date DESC
)
SELECT
  ROUND(AVG(score)::numeric, 2)::real  AS project_ccs_average,
  COUNT(*)::int                         AS eligible_developer_count
FROM latest_score_per_dev;
