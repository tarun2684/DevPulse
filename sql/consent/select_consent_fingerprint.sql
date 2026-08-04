/* @name SelectConsentFingerprint */
-- Returns a single MD5 hash that captures the consent state of every member
-- in a workspace.  Used as a component of Redis cache keys for individual-data
-- payloads (Rules §4.6.1).
--
-- When any member's consent state, metrics_consent, or ai_narrative_consent
-- changes, this fingerprint changes, automatically invalidating all cached
-- individual-data entries for the workspace (Rules §4.6.2).
--
-- Returns NULL if the workspace has no members with consent_states rows.
--
-- Parameters:
--   $1  workspace_id  UUID
SELECT
  md5(
    string_agg(
      cs.membership_id::text
        || ':' || cs.state
        || ':' || cs.metrics_consent::text
        || ':' || cs.ai_narrative_consent::text,
      ','
      ORDER BY cs.membership_id
    )
  ) AS fingerprint
FROM consent_states cs
INNER JOIN memberships m ON m.id = cs.membership_id
WHERE m.workspace_id = $1::uuid
  AND m.status != 'removed';
