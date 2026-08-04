/* @name FindMembershipWithConsent */
-- Returns a membership joined with its consent state.
-- Used by the consent endpoint and by ConsentGuard for viewer-lookup.
--
-- Parameters:
--   $1  membership_id  UUID
SELECT
  m.id             AS membership_id,
  m.workspace_id,
  m.user_id,
  m.role,
  m.status         AS membership_status,
  m.invited_by,
  m.created_at     AS membership_created_at,
  cs.state         AS consent_state,
  cs.metrics_consent,
  cs.ai_narrative_consent,
  cs.invited_at,
  cs.accepted_at,
  cs.consent_granted_at,
  cs.paused_at,
  cs.pre_pause_state,
  cs.updated_at    AS consent_updated_at
FROM memberships m
LEFT JOIN consent_states cs ON cs.membership_id = m.id
WHERE m.id = $1::uuid;
