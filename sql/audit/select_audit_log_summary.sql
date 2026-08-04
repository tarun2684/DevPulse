-- select_audit_log_summary.sql
-- Aggregated audit log summary for Module 11.8 admin dashboard card.
--
-- Parameters:
--   $1  workspace_id   UUID
--   $2  from_ts        TIMESTAMPTZ|NULL
--   $3  to_ts          TIMESTAMPTZ|NULL
--
-- Returns three result sets in one query via CTEs + UNION ALL trick.
-- The service layer splits the single resultset on the `section` discriminator.
--
-- Section values:
--   'total'       — one row: { count }
--   'actor'       — up to 10 rows: { actor_user_id, actor_name, count }
--   'action_type' — up to 20 rows: { action_type, count }
--   'daily'       — one row per calendar day in range: { day, count }
--
-- Rules §5.2.7 — combined into one round-trip to avoid N+1.
-- Rules §5.3.2 — no user-supplied ORDER BY column.

WITH filtered AS (
  SELECT
    al.id,
    al.actor_user_id,
    u.full_name   AS actor_name,
    al.action_type,
    date_trunc('day', al.created_at AT TIME ZONE 'UTC')::date AS event_day
  FROM audit_log al
  LEFT JOIN users u ON u.id = al.actor_user_id
  WHERE
    al.workspace_id = $1::uuid
    AND ($2::timestamptz IS NULL OR al.created_at >= $2)
    AND ($3::timestamptz IS NULL OR al.created_at <= $3)
),

total_cte AS (
  SELECT
    'total'          AS section,
    NULL::uuid       AS actor_user_id,
    NULL::text       AS actor_name,
    NULL::text       AS action_type,
    NULL::date       AS event_day,
    COUNT(*)::bigint AS cnt,
    NULL::int        AS rank
  FROM filtered
),

actor_cte AS (
  SELECT
    'actor'          AS section,
    actor_user_id,
    actor_name,
    NULL::text       AS action_type,
    NULL::date       AS event_day,
    COUNT(*)::bigint AS cnt,
    ROW_NUMBER() OVER (ORDER BY COUNT(*) DESC) AS rank
  FROM filtered
  GROUP BY actor_user_id, actor_name
),

action_type_cte AS (
  SELECT
    'action_type'    AS section,
    NULL::uuid       AS actor_user_id,
    NULL::text       AS actor_name,
    action_type,
    NULL::date       AS event_day,
    COUNT(*)::bigint AS cnt,
    ROW_NUMBER() OVER (ORDER BY COUNT(*) DESC) AS rank
  FROM filtered
  GROUP BY action_type
),

daily_cte AS (
  SELECT
    'daily'          AS section,
    NULL::uuid       AS actor_user_id,
    NULL::text       AS actor_name,
    NULL::text       AS action_type,
    event_day,
    COUNT(*)::bigint AS cnt,
    NULL::int        AS rank
  FROM filtered
  GROUP BY event_day
)

SELECT * FROM total_cte
UNION ALL
SELECT * FROM actor_cte      WHERE rank <= 10
UNION ALL
SELECT * FROM action_type_cte WHERE rank <= 20
UNION ALL
SELECT * FROM daily_cte
ORDER BY section, rank NULLS LAST, event_day;
