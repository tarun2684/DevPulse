/* @name UpsertConsentState */
-- Insert or update the consent state row for a membership.
-- Called from within a transaction alongside the audit_log write.
--
-- Parameters:
--   $1  membership_id        UUID
--   $2  state                TEXT  (consent state value)
--   $3  metrics_consent      BOOLEAN
--   $4  ai_narrative_consent BOOLEAN
--   $5  invited_at           TIMESTAMPTZ | NULL
--   $6  accepted_at          TIMESTAMPTZ | NULL
--   $7  consent_granted_at   TIMESTAMPTZ | NULL
--   $8  paused_at            TIMESTAMPTZ | NULL
--   $9  pre_pause_state      TEXT | NULL
INSERT INTO consent_states (
  membership_id,
  state,
  metrics_consent,
  ai_narrative_consent,
  invited_at,
  accepted_at,
  consent_granted_at,
  paused_at,
  pre_pause_state,
  updated_at
)
VALUES (
  $1::uuid,
  $2::text,
  $3::boolean,
  $4::boolean,
  $5::timestamptz,
  $6::timestamptz,
  $7::timestamptz,
  $8::timestamptz,
  $9::text,
  now()
)
ON CONFLICT (membership_id) DO UPDATE
  SET state                = EXCLUDED.state,
      metrics_consent      = EXCLUDED.metrics_consent,
      ai_narrative_consent = EXCLUDED.ai_narrative_consent,
      invited_at           = COALESCE(consent_states.invited_at, EXCLUDED.invited_at),
      accepted_at          = COALESCE(consent_states.accepted_at, EXCLUDED.accepted_at),
      consent_granted_at   = COALESCE(consent_states.consent_granted_at, EXCLUDED.consent_granted_at),
      paused_at            = EXCLUDED.paused_at,
      pre_pause_state      = EXCLUDED.pre_pause_state,
      updated_at           = now()
RETURNING
  membership_id,
  state,
  metrics_consent,
  ai_narrative_consent,
  invited_at,
  accepted_at,
  consent_granted_at,
  paused_at,
  pre_pause_state,
  updated_at;
