-- select_audit_log_page.sql
-- Paginated audit log list for Module 11.8.
--
-- Parameters (all positional):
--   $1  workspace_id         UUID      — required
--   $2  actor_user_id        UUID|NULL — filter: exact match on actor_user_id
--   $3  action_type_filter   TEXT|NULL — filter: exact match OR LIKE prefix
--                                        (caller appends '%' for prefix scans)
--   $4  action_type_exact    BOOLEAN   — true = use =, false = use LIKE
--   $5  from_ts              TIMESTAMPTZ|NULL — filter: created_at >= from_ts
--   $6  to_ts                TIMESTAMPTZ|NULL — filter: created_at <= to_ts
--   $7  target_ref           TEXT|NULL — filter: exact match on target_ref
--   $8  cursor_created_at    TIMESTAMPTZ|NULL — keyset pagination lower bound
--   $9  cursor_id            BIGINT|NULL      — keyset pagination tiebreaker
--   $10 page_size            INT       — max rows to return (capped at 100 by service)
--
-- Sort: created_at DESC, id DESC (stable for ties within the same second).
-- Keyset pagination:  next page passes (created_at, id) of last row as cursor.
-- JOINs users to denormalise actor_name into the response.
--
-- Rules §5.2.6 — columns listed explicitly (no SELECT *).
-- Rules §5.2.7 — single query; no N+1.
-- Rules §5.3.2 — ORDER BY uses fixed columns, not user input.
-- Rules §5.3.3 — LIMIT comes from parameter; service caps at 100.

SELECT
  al.id,
  al.workspace_id,
  al.actor_user_id,
  u.full_name          AS actor_name,
  al.action_type,
  al.target_type,
  al.target_id,
  al.target_ref,
  al.prior_state,
  al.new_state,
  al.metadata,
  al.created_at
FROM audit_log al
LEFT JOIN users u ON u.id = al.actor_user_id
WHERE
  al.workspace_id = $1::uuid
  AND ($2::uuid IS NULL   OR al.actor_user_id = $2::uuid)
  AND (
    $3::text IS NULL
    OR (
      $4::boolean = TRUE  AND al.action_type = $3
      OR
      $4::boolean = FALSE AND al.action_type LIKE $3
    )
  )
  AND ($5::timestamptz IS NULL OR al.created_at >= $5)
  AND ($6::timestamptz IS NULL OR al.created_at <= $6)
  AND ($7::text IS NULL   OR al.target_ref = $7)
  -- Keyset: rows strictly older than cursor, or same second with smaller id
  AND (
    $8::timestamptz IS NULL
    OR al.created_at < $8
    OR (al.created_at = $8 AND al.id < $9::bigint)
  )
ORDER BY al.created_at DESC, al.id DESC
LIMIT $10::int;
