/*
 * select_workload_project_concentrations.sql — Module 15.4 Workload Balance
 *
 * Returns the most-recent concentration_index per active project for a
 * workspace, used as one of the aggregate inputs to the workload_balance
 * LLM prompt. No individual developer names or IDs are returned.
 *
 * "Active" = the project had at least one project_aggregate row in the last
 * 4 weeks and its concentration_index is not null (i.e. at least one commit
 * landed so a concentration index could be computed).
 *
 * $1  workspace_id  UUID
 * $2  period_end    DATE  — latest period_start to consider (= current period)
 *
 * Columns returned:
 *   project_id          UUID
 *   project_name        TEXT
 *   concentration_index REAL  (0.0 – 100.0 — top contributor's share of commits)
 *   period_start        DATE  (most-recent period that has a non-null value)
 */
SELECT DISTINCT ON (pa.project_id)
  pa.project_id,
  p.name  AS project_name,
  pa.concentration_index,
  pa.period_start
FROM project_aggregates pa
JOIN projects p ON p.id = pa.project_id
WHERE pa.workspace_id       = $1::uuid
  AND pa.period_type        = 'weekly'
  AND pa.period_start       >  ($2::date - INTERVAL '28 days')
  AND pa.period_start       <= $2::date
  AND pa.concentration_index IS NOT NULL
ORDER BY pa.project_id, pa.period_start DESC;
