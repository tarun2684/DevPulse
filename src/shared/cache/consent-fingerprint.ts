/**
 * consent-fingerprint.ts
 * PRD §7.1 / Rules §4.6.1–4.6.2
 *
 * The consent fingerprint is a sha256 hex digest of the sorted set of
 * (membership_id, consent_state) pairs for a workspace. It is embedded in
 * every Redis cache key that touches individual developer data. When any
 * developer's consent state changes, the fingerprint changes, causing any
 * stale cached payload to miss automatically.
 *
 * Two responsibilities:
 *   1. computeConsentFingerprint(workspaceId, db) — query Postgres and return
 *      the current fingerprint (cached in Redis for 60 s).
 *   2. invalidateConsentFingerprint(workspaceId, redis) — delete the cached
 *      fingerprint so the next cache read forces a fresh DB query.
 *
 * Rules §4.6.2: ConsentService MUST call invalidateConsentFingerprint in the
 * same request lifecycle as any consent state change.
 */

import type { WorkspaceId } from '../types/branded.js';
import type { Pool } from 'pg';
import type { Redis } from 'ioredis';

/** Redis TTL for the cached fingerprint value (seconds). */
const FINGERPRINT_TTL_S = 60;

function fingerprintCacheKey(workspaceId: WorkspaceId): string {
  return `dp:consent_fp:${workspaceId}`;
}

/**
 * Returns the current consent fingerprint for the workspace.
 *
 * Resolution order:
 *   1. Redis cache (TTL = 60 s) — avoids a DB round-trip on every dashboard
 *      request during the common case where consent has not changed.
 *   2. Postgres sha256 query — single aggregate query, no rows transferred.
 *      Result is cached back into Redis.
 *
 * Returns 'empty' for workspaces with no consent_states rows (e.g. a brand-
 * new workspace). This is a stable, deterministic value that still safely
 * differentiates an empty workspace from one with data.
 *
 * @example
 * const fp = await computeConsentFingerprint(workspaceId, db, redis);
 * const cacheKey = buildDashboardCacheKey({ workspaceId, view: 'team', ..., consentFingerprint: fp });
 */
export async function computeConsentFingerprint(
  workspaceId: WorkspaceId,
  db:           Pool,
  redis:        Redis,
): Promise<string> {
  const redisKey = fingerprintCacheKey(workspaceId);

  const cached = await redis.get(redisKey);
  if (cached !== null) return cached;

  const result = await db.query<{ fingerprint: string | null }>(
    `SELECT encode(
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
     WHERE cs.workspace_id = $1::uuid`,
    [workspaceId],
  );

  const fingerprint = result.rows[0]?.fingerprint ?? 'empty';
  await redis.set(redisKey, fingerprint, 'EX', FINGERPRINT_TTL_S);
  return fingerprint;
}

/**
 * Invalidates the cached consent fingerprint for a workspace.
 *
 * MUST be called by ConsentService on every consent state change
 * (Rules §4.6.2). After invalidation the next computeConsentFingerprint call
 * re-fetches from Postgres, gets a new hash, and all individual-data dashboard
 * cache keys referencing the old fingerprint auto-miss.
 *
 * @example
 * // Inside ConsentService.updateConsentState(), after the DB write:
 * await invalidateConsentFingerprint(workspaceId, redis);
 */
export async function invalidateConsentFingerprint(
  workspaceId: WorkspaceId,
  redis:        Redis,
): Promise<void> {
  await redis.del(fingerprintCacheKey(workspaceId));
}
