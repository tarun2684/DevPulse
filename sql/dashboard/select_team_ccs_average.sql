/* @name SelectTeamCcsAverage */
/*
 * select_team_ccs_average.sql
 * PRD §7.2 — Team Commit Context Score average.
 *
 * Averages the latest commit_context_scores.score for each developer in the
 * workspace who has at least one score row where active_days_in_window >= 3
 * AND the score date falls within [date_from, date_to].
 *
 * Per PRD §7.2: "average of all developers' scores who have at least 3 active
 * days in the range". We use the LATEST score per developer in the range
 * (the trailing-14-day window score most recently computed within the range)
 * so we don't double-count developers who have multiple score rows.
 *
 * This is a workspace-level anonymous aggregate — no developer names returned,
 * no ConsentGuard required (Rules §4.2 does NOT apply to team-level metrics).
 *
 * EXPLAIN baseline: Index Scan on commit_context_scores_workspace_date_idx
 * (workspace_id, date) — covers the WHERE clause exactly. DISTINCT ON uses
 * a sort on (membership_id, date DESC) which benefits from
 * commit_context_scores_membership_date_idx. Estimated: < 3 ms for 20-dev
 * workspace over 30-day range.
 *
 * @param $1::uuid  workspace_id
 * @param $2::date  date_from
 * @param $3::date  date_to
 */
WITH latest_score_per_dev AS (
  -- Pick the most recent score in range per developer.
  SELECT DISTINCT ON (ccs.membership_id)
    ccs.membership_id,
    ccs.score,
    ccs.active_days_in_window
  FROM commit_context_scores ccs
  WHERE ccs.workspace_id = $1::uuid
    AND ccs.date         BETWEEN $2::date AND $3::date
    AND ccs.score        IS NOT NULL
    AND ccs.active_days_in_window >= 3
  ORDER BY ccs.membership_id, ccs.date DESC
)
SELECT
  ROUND(AVG(score)::numeric, 2)::real   AS team_ccs_average,
  COUNT(*)::int                          AS eligible_developer_count
FROM latest_score_per_dev;
