/* @name SelectProjectMembers */
/*
 * select_project_members.sql
 * PRD §7.4 — Project KPI Dashboard: all membership IDs for a project.
 *
 * Returns the distinct set of membership_ids who contributed at least one
 * commit to any of this project's repos in the given date range.
 * Used by the service to batch-fetch consent decisions before applying
 * ConsentGuard.buildDecisionMap() (avoids N+1 guard calls — Rules §10.2).
 *
 * @param $1::uuid  workspace_id
 * @param $2::uuid  project_id
 * @param $3::date  date_from
 * @param $4::date  date_to
 */
SELECT DISTINCT c.author_membership_id AS membership_id
FROM commits c
JOIN project_repos pr ON pr.repository_id = c.repository_id
WHERE pr.project_id             = $2::uuid
  AND c.workspace_id            = $1::uuid
  AND c.author_membership_id    IS NOT NULL
  AND c.committed_at::date      BETWEEN $3::date AND $4::date;
