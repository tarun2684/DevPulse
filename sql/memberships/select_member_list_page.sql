-- select_member_list_page.sql
-- Module 11.2: paginated member list for GET /workspaces/:id/members
--
-- Returns members with their consent state, last active date, and aggregated
-- git identities.  Admin-only endpoint; consent_state is visible to admins
-- for operational purposes (PRD §11.3) — this is NOT a consent guard
-- violation.  The data BEHIND the consent state is not returned here.
--
-- Filters (all optional, NULL = skip filter):
--   $2   role             TEXT | NULL   ('admin' | 'manager' | 'developer')
--   $3   status_filter    TEXT | NULL   ('invited' | 'active' | 'removed')
--   $4   consent_filter   TEXT | NULL   exact consent_states.state value
--   $5   has_identities   BOOLEAN | NULL  TRUE = only members WITH git identities
--
-- Cursor pagination (keyset on (membership_created_at DESC, membership_id DESC)):
--   $6   cursor_created_at  TIMESTAMPTZ | NULL
--   $7   cursor_id          UUID | NULL
--   $8   page_size          INTEGER  (caller caps at 100)
--
-- Parameters:
--   $1  workspace_id        UUID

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

  -- last_active_at: latest date this member had any daily activity
  (
    SELECT MAX(dda.date)
    FROM   dev_daily_aggregates dda
    WHERE  dda.membership_id = m.id
  )                                       AS last_active_at,

  -- platform_usernames: JSON array of {id, platform, handle, external_user_id}
  -- NULL when no identities exist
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

WHERE  m.workspace_id = $1::uuid

  -- optional role filter
  AND ($2::text IS NULL OR m.role = $2::text)

  -- optional status filter
  AND ($3::text IS NULL OR m.status = $3::text)

  -- optional consent_state filter
  AND ($4::text IS NULL OR cs.state = $4::text)

  -- optional has_identities filter
  AND (
    $5::boolean IS NULL
    OR (
      $5 = TRUE  AND EXISTS (SELECT 1 FROM git_identities gi2 WHERE gi2.membership_id = m.id)
    )
    OR (
      $5 = FALSE AND NOT EXISTS (SELECT 1 FROM git_identities gi2 WHERE gi2.membership_id = m.id)
    )
  )

  -- keyset cursor (created_at DESC, id DESC)
  AND (
    $6::timestamptz IS NULL
    OR m.created_at < $6::timestamptz
    OR (m.created_at = $6::timestamptz AND m.id < $7::uuid)
  )

ORDER BY m.created_at DESC, m.id DESC
LIMIT  $8::int;
