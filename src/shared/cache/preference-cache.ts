/**
 * preference-cache.ts — Redis cache for notification preferences.
 *
 * Per-user preference rows are loaded on every enqueue() call and inside
 * quiet-hours checks in BullMQ workers. Caching them avoids a DB hit on
 * every notification fan-out while still reflecting user changes within the
 * TTL window.
 *
 * Cache key:
 *   dp:notif:pref:{userId}
 *
 * TTL: 300 s (5 min). Preference changes call invalidate() immediately so the
 * stale window in practice is bounded by the PATCH handler latency, not the TTL.
 *
 * Rules §10.4 — individual-data cache keys include the consent fingerprint;
 *   preferences are NOT individual developer data (they are the user's own
 *   settings) so a consent fingerprint is not required here.
 */

import type { Redis } from 'ioredis';

const KEY_PREFIX = 'dp:notif:pref';
const TTL_SECONDS = 300;

function key(userId: string): string {
  return `${KEY_PREFIX}:${userId}`;
}

/**
 * Store serialised preference rows for a user in Redis.
 *
 * @example
 * await setPreferenceCache(redis, userId, prefRows);
 */
export async function setPreferenceCache(
  redis: Redis,
  userId: string,
  rows:   unknown,
): Promise<void> {
  await redis.set(key(userId), JSON.stringify(rows), 'EX', TTL_SECONDS);
}

/**
 * Retrieve cached preference rows for a user.
 * Returns null on cache miss — caller must re-query the DB.
 *
 * @example
 * const cached = await getPreferenceCache(redis, userId);
 * if (!cached) { const rows = await db.query(...); }
 */
export async function getPreferenceCache<T>(
  redis:  Redis,
  userId: string,
): Promise<T | null> {
  const raw = await redis.get(key(userId));
  if (!raw) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

/**
 * Invalidate a user's preference cache entry.
 * Called by the PATCH /notifications/preferences handler immediately after the
 * DB upsert, so the next enqueue() sees the fresh preference without waiting
 * for the TTL to expire.
 *
 * @example
 * await invalidatePreferenceCache(redis, userId);
 */
export async function invalidatePreferenceCache(
  redis:  Redis,
  userId: string,
): Promise<void> {
  await redis.del(key(userId));
}
