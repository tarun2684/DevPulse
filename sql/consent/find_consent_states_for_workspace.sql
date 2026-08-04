/* @name FindConsentStatesForWorkspace */
-- Returns consent state for every non-removed member of a workspace.
-- Used by the member list endpoint (admin visibility of consent states)
-- and by batch consent checks in report/dashboard generation.
--
-- Parameters:
--   $1  workspace_id  UUID
SELECT
  m.id               AS membership_id,
  m.user_id,
  m.role,
  m.status           AS membership_status,
  cs.state           AS consent_state,
  cs.metrics_consent,
  cs.ai_narrative_consent,
  cs.invited_at,
  cs.accepted_at,
  cs.consent_granted_at,
  cs.paused_at,
  cs.updated_at      AS consent_updated_at
FROM memberships m
LEFT JOIN consent_states cs ON cs.membership_id = m.id
WHERE m.workspace_id = $1::uuid
  AND m.status != 'removed'
ORDER BY m.created_at ASC;
