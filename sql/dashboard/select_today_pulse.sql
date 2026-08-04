/* @name SelectTodayPulse */
/*
 * select_today_pulse.sql
 * PRD §7.1 — AI Today's Pulse summary card at the top of team view.
 *
 * Returns team-level insights generated for today (period_date = CURRENT_DATE
 * in the workspace timezone). Only subject_type = 'team' rows are returned —
 * no individual developer data, no consent check required at this query level.
 * The service layer maps these rows into the TodaysPulse card shape.
 *
 * Columns returned:
 *   id, type, severity, subject_type, subject_id, body, confidence,
 *   source_data_ref, is_aggregate_only, created_at
 *
 * Rules §4.3: team-level insights carry no individual attribution — safe to
 * surface to all roles without a per-developer ConsentGuard call.
 *
 * @param $1::uuid   workspace_id
 * @param $2::date   period_date  (caller passes workspace-tz "today" date)
 */
SELECT
  i.id,
  i.type,
  i.severity,
  i.subject_type,
  i.subject_id,
  i.body,
  i.confidence,
  i.source_data_ref,
  i.is_aggregate_only,
  i.created_at
FROM insights i
WHERE i.workspace_id   = $1::uuid
  AND i.period_date    = $2::date
  AND i.subject_type   = 'team'
  AND i.dismissed_at   IS NULL
ORDER BY
  -- critical first, then warning, then info
  CASE i.severity
    WHEN 'critical' THEN 1
    WHEN 'warning'  THEN 2
    ELSE                 3
  END,
  i.created_at DESC
LIMIT 20;
