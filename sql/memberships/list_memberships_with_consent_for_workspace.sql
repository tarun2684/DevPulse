/* @name ListMembershipsWithConsentForWorkspace */
-- Returns all non-removed memberships for a workspace, each with their
-- consent state and the user's name/email.
-- Used by GET /workspaces/:id/members (admin/manager).
-- Name and email are ONLY included here; display layer applies
-- pseudonymisation (pseudonymise workspace flag is enforced in the service
-- layer, not in SQL, so that the query stays reusable).
--
-- Parameters:
--   $1  workspace_id  UUID
SELECT
  m.id              AS membership_id,
  m.workspace_id,
  m.user_id,
  m.role,
  m.status          AS membership_status,
  m.invited_by,
  m.created_at      AS membership_created_at,
  u.email,
  u.full_name,
  cs.state          AS consent_state,
  cs.metrics_consent,
  cs.ai_narrative_consent,
  cs.invited_at,
  cs.accepted_at,
  cs.consent_granted_at,
  cs.paused_at,
  cs.updated_at     AS consent_updated_at
FROM memberships m
INNER JOIN users u         ON u.id  = m.user_id
LEFT  JOIN consent_states cs ON cs.membership_id = m.id
WHERE m.workspace_id = $1::uuid
  AND m.status       != 'removed'
ORDER BY m.created_at ASC;
