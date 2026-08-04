/* @name SelectTeamTodayPulseInsights */
/*
 * select_team_today_pulse_insights.sql
 * PRD §7.2 — Today's Pulse: team-level insights for the current day.
 *
 * Returns up to 5 team-level (subject_type='team') insights for the given
 * period_date, ordered by severity (critical → warning → info) then by
 * creation time descending. The caller composes these with a one-line
 * LLM-generated narrative (tone-guardrail-checked) to build the Today's
 * Pulse card.
 *
 * No consent check required: subject_type='team' rows carry no individual
 * attribution (PRD §4.3, Rules §4.2 does not apply).
 *
 * @param $1::uuid  workspace_id
 * @param $2::date  period_date   (workspace-tz today)
 */
SELECT
  i.id,
  i.type,
  i.severity,
  i.body,
  i.confidence,
  i.source_data_ref,
  i.created_at
FROM insights i
WHERE i.workspace_id  = $1::uuid
  AND i.period_date   = $2::date
  AND i.subject_type  = 'team'
ORDER BY
  CASE i.severity
    WHEN 'critical' THEN 1
    WHEN 'warning'  THEN 2
    ELSE                 3
  END,
  i.created_at DESC
LIMIT 5;
