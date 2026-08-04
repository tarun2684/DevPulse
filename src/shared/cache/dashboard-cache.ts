/**
 * dashboard-cache.ts
 * PRD §7.1 — Redis cache layer for dashboard payloads.
 *
 * Cache key structure:
 *   dp:dashboard:{workspaceId}:{view}:{dateRangeHash}:{filtersHash}:{consentFingerprint}
 *
 * TTLs (Rules §10.4 / PRD §7.1 spec):
 *   Team view, business hours (07:00–19:00 workspace-local):  60 s
 *   Individual view, business hours:                          30 s
 *   All views, off-hours:                                    300 s
 *   Today's Pulse card (team, keyed separately):             120 s
 *
 * The consent fingerprint component ensures that any consent state change
 * auto-invalidates individual-data payloads (Rules §4.6.1/§4.6.2). Team-view
 * payloads that contain no individual data still embed the fingerprint so that
 * a consent change that might affect aggregate labels (e.g. "3 non-consented
 * developers" dropping to "2") is reflected promptly.
 *
 * Cache stampede protection: callers SHOULD use getOrSet() which serialises
 * concurrent misses for the same key via a short NX lock (Rules §10.5).
 */

import { createHash }  from 'node:crypto';
import type { Redis }  from 'ioredis';

// ---------------------------------------------------------------------------
// View / filter types (mirrored from dashboard.schemas.ts to avoid circular
// imports — keep these in sync)
// ---------------------------------------------------------------------------

export type DashboardView = 'team' | 'individual' | 'project';

export interface DashboardCacheKeyParams {
  workspaceId:        string;
  view:               DashboardView;
  dateFrom:           string;  // ISO date YYYY-MM-DD
  dateTo:             string;  // ISO date YYYY-MM-DD
  projectIds:         string[];
  membershipIds:      string[];
  repositoryIds:      string[];
  consentFingerprint: string;
}

/** Stable hash of dashboard filter params for use in the cache key. */
function hashFilters(params: Pick<DashboardCacheKeyParams, 'projectIds' | 'membershipIds' | 'repositoryIds'>): string {
  const canonical = JSON.stringify({
    p: [...params.projectIds].sort(),
    m: [...params.membershipIds].sort(),
    r: [...params.repositoryIds].sort(),
  });
  return createHash('sha256').update(canonical).digest('hex').slice(0, 16);
}

/** Stable hash of the date range component. */
function hashDateRange(dateFrom: string, dateTo: string): string {
  return createHash('sha256').update(`${dateFrom}|${dateTo}`).digest('hex').slice(0, 16);
}

/**
 * Builds the fully-qualified Redis key for a dashboard payload.
 *
 * @example
 * const key = buildDashboardCacheKey({
 *   workspaceId: 'ws-123',
 *   view: 'team',
 *   dateFrom: '2026-06-01',
 *   dateTo: '2026-06-07',
 *   projectIds: [],
 *   membershipIds: [],
 *   repositoryIds: [],
 *   consentFingerprint: 'abc123',
 * });
 * // => 'dp:dashboard:ws-123:team:<dateHash>:<filtersHash>:abc123'
 */
export function buildDashboardCacheKey(params: DashboardCacheKeyParams): string {
  const dateHash    = hashDateRange(params.dateFrom, params.dateTo);
  const filtersHash = hashFilters(params);
  return [
    'dp:dashboard',
    params.workspaceId,
    params.view,
    dateHash,
    filtersHash,
    params.consentFingerprint,
  ].join(':');
}

/** Separate key for the Today's Pulse card — shorter TTL, team-only. */
export function buildTodaysPulseCacheKey(workspaceId: string, dateStr: string): string {
  return `dp:today_pulse:${workspaceId}:${dateStr}`;
}

// ---------------------------------------------------------------------------
// TTL resolution
// ---------------------------------------------------------------------------

/**
 * Returns the appropriate TTL in seconds for a dashboard cache entry.
 *
 * Business hours = 07:00–19:00 in the workspace timezone. The caller is
 * responsible for determining `isBusinessHours` by converting `now()` to the
 * workspace timezone before calling this function.
 *
 * @example
 * const ttl = resolveTtl('individual', true);  // => 30
 * const ttl = resolveTtl('team', false);        // => 300
 */
export function resolveTtl(view: DashboardView, isBusinessHours: boolean): number {
  if (!isBusinessHours) return 300;
  return view === 'individual' ? 30 : 60;
}

/** TTL for the Today's Pulse card (seconds). */
export const TODAY_PULSE_TTL_S = 120;

// ---------------------------------------------------------------------------
// get / set helpers
// ---------------------------------------------------------------------------

/**
 * Fetches a cached JSON payload. Returns `null` on miss.
 *
 * @example
 * const cached = await getCached<TeamKpiPayload>(redis, cacheKey);
 * if (cached) return cached;
 */
export async function getCached<T>(redis: Redis, key: string): Promise<T | null> {
  const raw = await redis.get(key);
  if (raw === null) return null;
  return JSON.parse(raw) as T;
}

/**
 * Stores a JSON payload with the given TTL.
 *
 * @example
 * await setCached(redis, cacheKey, payload, ttlSeconds);
 */
export async function setCached(redis: Redis, key: string, value: unknown, ttlSeconds: number): Promise<void> {
  await redis.set(key, JSON.stringify(value), 'EX', ttlSeconds);
}

/**
 * Fetch-or-compute with a short NX lock to prevent cache stampede
 * (Rules §10.5). If two concurrent requests miss the same key, one acquires
 * the lock and computes; the other waits up to `lockWaitMs` then falls through
 * to compute anyway (safe, just slightly redundant).
 *
 * @example
 * const result = await getOrSet(redis, key, 60, () => fetchTeamKpis(db, params));
 */
export async function getOrSet<T>(
  redis:       Redis,
  key:         string,
  ttlSeconds:  number,
  compute:     () => Promise<T>,
  lockWaitMs = 200,
): Promise<T> {
  // Fast path — cache hit.
  const cached = await getCached<T>(redis, key);
  if (cached !== null) return cached;

  // Acquire a short NX lock to serialise concurrent misses.
  const lockKey = `${key}:lock`;
  const acquired = await redis.set(lockKey, '1', 'EX', 5, 'NX');

  if (!acquired) {
    // Another request is computing. Wait briefly then fall through.
    await new Promise<void>((resolve) => setTimeout(resolve, lockWaitMs));
    const retried = await getCached<T>(redis, key);
    if (retried !== null) return retried;
  }

  try {
    const value = await compute();
    await setCached(redis, key, value, ttlSeconds);
    return value;
  } finally {
    await redis.del(lockKey);
  }
}
