-- select_team_kudos_summary.sql
-- Workspace-level kudos aggregates for GET /api/v1/team/kudos.
-- Returns: top_givers (top 10 by count), top_receivers (top 10 by count),
--          total_this_week, total_all_time.
-- Includes removed members (past kudos visible — PRD §9.5).
--
-- $1  workspace_id  UUID
-- $2  week_start    TIMESTAMPTZ  (start of current ISO week, e.g. 2026-06-29T00:00:00Z)

WITH
week_kudos AS (
  SELECT *
  FROM   kudos
  WHERE  workspace_id = $1
    AND  created_at  >= $2
),

all_kudos AS (
  SELECT *
  FROM   kudos
  WHERE  workspace_id = $1
),

top_givers AS (
  SELECT
    k.from_membership_id  AS membership_id,
    u.display_name,
    u.avatar_url,
    COUNT(*)              AS kudos_given
  FROM   all_kudos k
  JOIN   memberships m ON m.id  = k.from_membership_id
  JOIN   users       u ON u.id  = m.user_id
  GROUP  BY k.from_membership_id, u.display_name, u.avatar_url
  ORDER  BY kudos_given DESC
  LIMIT  10
),

top_receivers AS (
  SELECT
    k.to_membership_id    AS membership_id,
    u.display_name,
    u.avatar_url,
    COUNT(*)              AS kudos_received
  FROM   all_kudos k
  JOIN   memberships m ON m.id  = k.to_membership_id
  JOIN   users       u ON u.id  = m.user_id
  GROUP  BY k.to_membership_id, u.display_name, u.avatar_url
  ORDER  BY kudos_received DESC
  LIMIT  10
),

totals AS (
  SELECT
    (SELECT COUNT(*) FROM week_kudos)  AS total_this_week,
    (SELECT COUNT(*) FROM all_kudos)   AS total_all_time
)

SELECT
  json_agg(
    json_build_object(
      'membership_id', g.membership_id,
      'display_name',  g.display_name,
      'avatar_url',    g.avatar_url,
      'kudos_given',   g.kudos_given
    ) ORDER BY g.kudos_given DESC
  )                                 AS top_givers,
  (SELECT json_agg(
    json_build_object(
      'membership_id',  r.membership_id,
      'display_name',   r.display_name,
      'avatar_url',     r.avatar_url,
      'kudos_received', r.kudos_received
    ) ORDER BY r.kudos_received DESC
  ) FROM top_receivers r)           AS top_receivers,
  t.total_this_week,
  t.total_all_time
FROM   top_givers g
CROSS  JOIN totals t
GROUP  BY t.total_this_week, t.total_all_time;
