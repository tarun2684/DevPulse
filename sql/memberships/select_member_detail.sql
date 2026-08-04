-- select_member_detail.sql
-- Module 11.2: full member detail for GET /memberships/:id
--
-- Same field set as select_member_list_page.sql but for a single membership.
-- workspace_id scope guard prevents cross-workspace access.
--
-- Parameters:
--   $1  membership_id  UUID
--   $2  workspace_id   UUID  (scope guard)

SELECT
  m.id                                    AS membership_id,
  m.workspace_id,
  m.user_id,
  m.role,
  m.status                                AS membership_status,
  m.invited_by,
  m.removed_at,
  m.admin_notes,
  m.created_at                            AS joined_at,
  u.email,
  u.full_name,
  cs.state                                AS consent_state,
  COALESCE(cs.metrics_consent,      FALSE) AS metrics_consent,
  COALESCE(cs.ai_narrative_consent, FALSE) AS ai_narrative_consent,
  cs.invited_at,
  cs.accepted_at,
  cs.consent_granted_at,
  cs.paused_at,
  cs.updated_at                           AS consent_updated_at,

  (
    SELECT MAX(dda.date)
    FROM   dev_daily_aggregates dda
    WHERE  dda.membership_id = m.id
  )                                       AS last_active_at,

  (
    SELECT jsonb_agg(
             jsonb_build_object(
               'id',               gi.id,
               'platform',         gi.platform,
               'handle',           gi.handle,
               'external_user_id', gi.external_user_id
             ) ORDER BY gi.platform, gi.handle
           )
    FROM   git_identities gi
    WHERE  gi.membership_id = m.id
  )                                       AS platform_usernames

FROM   memberships m
INNER  JOIN users u           ON u.id  = m.user_id
LEFT   JOIN consent_states cs ON cs.membership_id = m.id

WHERE  m.id           = $1::uuid
  AND  m.workspace_id = $2::uuid;
