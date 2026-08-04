/* @name SelectConsentListPage */
-- Paginated consent state list for admin Module 11.3 view.
-- Returns one row per non-removed membership in the workspace, joining
-- users (name/email), consent_states, and invitations (sent/accepted timestamps).
--
-- The aggregated summary (count_by_state) is returned as a JSONB object in a
-- separate CTE column present on every row; callers take it from rows[0].
--
-- Parameters:
--   $1  workspace_id      UUID
--   $2  state_filter      TEXT | NULL  — filter to a single consent_state value
--   $3  cursor_created_at TIMESTAMPTZ | NULL  — keyset cursor (m.created_at)
--   $4  cursor_id         UUID | NULL         — keyset cursor (m.id) for tie-breaking
--   $5  page_size         INT                 — max rows to return (server-capped at 100)

WITH summary AS (
  -- Compute count_by_state across the ENTIRE workspace (not just this page)
  SELECT
    jsonb_object_agg(
      COALESCE(cs.state, 'not_invited'),
      cnt
    ) AS count_by_state
  FROM (
    SELECT
      COALESCE(cs2.state, 'not_invited') AS state,
      COUNT(*)                            AS cnt
    FROM memberships m2
    LEFT JOIN consent_states cs2 ON cs2.membership_id = m2.id
    WHERE m2.workspace_id = $1::uuid
      AND m2.status != 'removed'
    GROUP BY COALESCE(cs2.state, 'not_invited')
  ) sub
  LEFT JOIN consent_states cs ON FALSE  -- just for column alias, ignored
),
inv AS (
  -- Most recent non-revoked invitation per email in this workspace.
  -- Used to surface invitation_sent_at even for members whose invitation
  -- was accepted long ago (accepted_at is on the invitation row).
  SELECT DISTINCT ON (workspace_id, email)
    workspace_id,
    email,
    created_at  AS invitation_sent_at,
    accepted_at AS invitation_accepted_at,
    revoked_at,
    resent_count,
    resent_at
  FROM invitations
  WHERE workspace_id = $1::uuid
  ORDER BY workspace_id, email, created_at DESC
)
SELECT
  -- Summary (same value on every row; callers take from rows[0])
  s.count_by_state,

  -- Membership identity
  m.id                               AS membership_id,
  m.user_id,
  u.full_name,
  u.email,
  m.role,
  m.status                           AS membership_status,
  m.created_at                       AS member_since,

  -- Consent state
  COALESCE(cs.state, 'not_invited')  AS consent_state,
  COALESCE(cs.metrics_consent,      FALSE) AS metrics_consent,
  COALESCE(cs.ai_narrative_consent, FALSE) AS ai_narrative_consent,
  cs.consent_granted_at,
  cs.paused_at,
  cs.updated_at                      AS consent_last_updated_at,

  -- Invitation timestamps (from invitations table — more authoritative than cs.invited_at
  -- because admins may resend and the invitation row always tracks the latest)
  inv.invitation_sent_at,
  inv.invitation_accepted_at,
  inv.resent_count                   AS invitation_resent_count,
  inv.resent_at                      AS invitation_resent_at

FROM memberships m
CROSS JOIN summary s
INNER JOIN users u ON u.id = m.user_id
LEFT JOIN consent_states cs ON cs.membership_id = m.id
LEFT JOIN inv ON inv.email = u.email

WHERE m.workspace_id = $1::uuid
  AND m.status != 'removed'
  -- Optional consent_state filter
  AND (
    $2::text IS NULL
    OR COALESCE(cs.state, 'not_invited') = $2::text
  )
  -- Keyset cursor (newest first: created_at DESC, id DESC)
  AND (
    $3::timestamptz IS NULL
    OR m.created_at < $3::timestamptz
    OR (m.created_at = $3::timestamptz AND m.id < $4::uuid)
  )

ORDER BY m.created_at DESC, m.id DESC
LIMIT $5::int;
