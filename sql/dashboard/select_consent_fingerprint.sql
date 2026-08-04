/* @name SelectConsentFingerprint */
/*
 * select_consent_fingerprint.sql
 * PRD §7.1 — Consent fingerprint for Redis cache key construction.
 *
 * Returns a single sha256 hex string computed from the sorted set of
 * (membership_id, state) pairs for all consent_states rows in the workspace.
 * Any consent change (state or scope flag flip) changes this hash, causing
 * any cached individual-data dashboard payload to miss and be re-fetched
 * (Rules §4.6.1 / §4.6.2).
 *
 * The sha256 is computed in Postgres to avoid pulling all rows into Node.
 * Result column: fingerprint TEXT
 *
 * @param $1::uuid  workspace_id
 */
SELECT
  encode(
    sha256(
      string_agg(
        cs.membership_id::text || ':' || cs.state,
        '|'
        ORDER BY cs.membership_id
      )::bytea
    ),
    'hex'
  ) AS fingerprint
FROM consent_states cs
WHERE cs.workspace_id = $1::uuid;
