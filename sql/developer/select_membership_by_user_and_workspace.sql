-- select_membership_by_user_and_workspace.sql
--
-- Resolves the caller's membership_id from (user_id, workspace_id).
-- Used exclusively by /me/* endpoints to derive the subject membership
-- from the authenticated session — never from a request parameter.
--
-- Returns NULL when the user has no active membership in the workspace
-- (status != 'active'), allowing the controller to return 404.
--
-- Plan tier is NOT included here — it is resolved at runtime by the
-- injected PlanResolver (shared/billing/plan-limits.ts), which is the
-- single source of truth for plan state (Phase 13 wires this to the
-- subscriptions table).
--
-- Rules §5.2.1 — positional bindings only.
-- Rules §5.2.6 — explicit column list, no SELECT *.

SELECT
  m.id           AS membership_id,
  m.workspace_id,
  m.user_id,
  m.role,
  m.status,
  w.timezone     AS workspace_timezone
FROM memberships m
INNER JOIN workspaces w ON w.id = m.workspace_id
WHERE m.user_id      = $1::uuid
  AND m.workspace_id = $2::uuid
  AND m.status       = 'active'
  AND w.deleted_at   IS NULL
