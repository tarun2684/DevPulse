/* @name SelectConsentAuditTimeline */
-- Full timeline of consent-related audit_log entries for a single membership.
-- Drawn from audit_log WHERE action_type LIKE 'consent.%' AND target_id = membership_id.
--
-- Satisfies the "you own your consent" trust invariant (PRD §1.3):
-- the developer can call this on their own membership to see every state change.
-- Admins can call it for any membership in their workspace.
--
-- actor_full_name is denormalized via a JOIN for readability.
-- PII rule (Rules §11.6.1): actor name is included here because this is an
-- admin endpoint AND the developer's own-consent-history endpoint — in both
-- cases the requester has a legitimate need to know who acted.
--
-- Parameters:
--   $1  membership_id   UUID  — the target membership
--   $2  workspace_id    UUID  — scope check: membership must be in this workspace
--
-- Scoped to the workspace to prevent membership ID enumeration across workspaces.

SELECT
  al.id              AS audit_id,
  al.action_type,
  al.actor_user_id,
  u.full_name        AS actor_full_name,
  al.prior_state,
  al.new_state,
  al.metadata,
  al.created_at
FROM audit_log al
LEFT JOIN users u ON u.id = al.actor_user_id
INNER JOIN memberships m
  ON m.id = $1::uuid
 AND m.workspace_id = $2::uuid   -- workspace scope check
WHERE al.target_type = 'membership'
  AND al.target_id   = $1::text
  AND al.action_type LIKE 'consent.%'
  AND al.workspace_id = $2::uuid
ORDER BY al.created_at DESC;
