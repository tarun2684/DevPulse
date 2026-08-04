-- select_active_goals_for_worker.sql
-- Fetches all active goals whose period_end >= today (still in window).
-- Used by the goal_progress worker to batch-process goals per workspace.
-- Includes ai_encouragement_opt_in and workspace_ai_settings.ai_enabled
-- so the worker can decide whether to generate encouragement without extra queries.
--
-- $1  workspace_id  UUID
-- $2  today         DATE  (workspace-local calendar date)

SELECT
  g.id,
  g.membership_id,
  g.kind,
  g.target,
  g.period_type,
  g.period_start::text    AS period_start,
  g.period_end::text      AS period_end,
  g.progress,
  g.encouragement_sent_at,
  m.user_id,
  m.ai_encouragement_opt_in,
  COALESCE(was.ai_enabled, TRUE) AS workspace_ai_enabled
FROM   personal_goals g
JOIN   memberships m ON m.id = g.membership_id
LEFT   JOIN workspace_ai_settings was ON was.workspace_id = m.workspace_id
WHERE  m.workspace_id = $1::uuid
  AND  g.status       = 'active'
  AND  g.period_end  >= $2::date
ORDER  BY g.membership_id, g.period_start;
