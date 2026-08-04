/* @name SelectTeamPulseRange */
/*
 * Returns team_pulse_snapshots rows for a workspace within a date range,
 * ordered period_start ASC (oldest → newest) so the caller can build a
 * chronological trend array without sorting in application code.
 *
 * $1 workspace_id UUID
 * $2 from_date    DATE  — inclusive lower bound (workspace-local)
 * $3 to_date      DATE  — inclusive upper bound (workspace-local)
 *
 * The index team_pulse_snapshots_workspace_period_idx covers
 * (workspace_id, period_start DESC); Postgres will use it for range scans
 * on workspace_id + period_start in either direction.
 *
 * Max range enforced at the service/controller layer (52 weeks = 364 days),
 * not here, so the SQL stays clean and the constraint is tested once.
 *
 * No consent guard — inherently aggregate, no individual data (PRD §15.1,
 * Rules §4.10 — visibility is RBAC-only for this table).
 */
SELECT
  workspace_id,
  period_start,
  energy_score,
  energy_band,
  cycle_time_p50_seconds,
  cycle_time_p90_seconds,
  throughput_commits,
  throughput_merges,
  throughput_variation,
  wip_open_prs,
  wip_growth_direction,
  computed_at,
  created_at,
  updated_at
FROM team_pulse_snapshots
WHERE workspace_id = $1::uuid
  AND period_start >= $2::date
  AND period_start <= $3::date
ORDER BY period_start ASC;
