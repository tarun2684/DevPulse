/*
 * select_workload_inputs_for_period.sql — Module 15.4 Workload Balance
 *
 * Returns the aggregated team-level inputs needed to generate a
 * workload_balance insight. All rows are workspace-aggregate — no individual
 * developer data appears in the result set (Rules §4.10.1 compute/read split;
 * WorkloadBalanceService never passes individual data to the LLM).
 *
 * $1  workspace_id  UUID
 * $2  period_end    DATE  — the Monday marking the end of the 4-week window
 *                          (= current period_start from the worker's perspective;
 *                          4 weeks back is period_end - INTERVAL '28 days').
 *
 * Two result sets are returned as separate queries (called individually by
 * the repository to keep result types clean):
 *   A) Weekly team_aggregates — last 4 weeks, oldest first.
 *   B) Project concentration_index — last available row per project (latest
 *      period_start <= $2), active projects only (concentration_index IS NOT NULL).
 *
 * This file covers query A. Query B is in select_workload_project_concentrations.sql.
 *
 * Columns returned:
 *   period_start              DATE
 *   total_commits             INT
 *   active_members_count      SMALLINT
 *   inactive_members_count    SMALLINT
 *   bus_factor                SMALLINT (nullable)
 *   collaboration_density     INT      (nullable)
 *   avg_pr_cycle_time_seconds INT      (nullable)
 *   pr_merge_rate             REAL     (nullable)
 */
SELECT
  period_start,
  total_commits,
  active_members_count,
  inactive_members_count,
  bus_factor,
  collaboration_density,
  avg_pr_cycle_time_seconds,
  pr_merge_rate
FROM team_aggregates
WHERE workspace_id = $1::uuid
  AND period_type  = 'weekly'
  AND period_start >  ($2::date - INTERVAL '28 days')
  AND period_start <= $2::date
ORDER BY period_start ASC;
