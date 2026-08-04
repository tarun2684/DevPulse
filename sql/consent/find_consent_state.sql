/* @name FindConsentState */
-- Retrieve the consent state for a single membership.
-- Used by ConsentGuard.assertCanView() for every individual-data access check.
--
-- Parameters:
--   $1  membership_id  UUID
SELECT
  cs.membership_id,
  cs.state,
  cs.metrics_consent,
  cs.ai_narrative_consent,
  cs.invited_at,
  cs.accepted_at,
  cs.consent_granted_at,
  cs.paused_at,
  cs.pre_pause_state,
  cs.updated_at
FROM consent_states cs
WHERE cs.membership_id = $1::uuid;
