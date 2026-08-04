/**
 * auth-rate-limit.ts — Per-IP and per-user rate limiters for auth endpoints.
 *
 * PRD §14.1–14.3 — Authentication methods, password management, 2FA
 * Rules §11.5.4 — Auth endpoints, password reset, magic link, and webhook
 *                  receivers are rate-limited.
 *                  Defaults: 60/min/IP, 1000/hour/user.
 *
 * Covered endpoints:
 *   POST /auth/register            — 10/min/IP (registration burst prevention)
 *   POST /auth/login               — 20/min/IP, 60/min/user
 *   POST /auth/magic-link/request  — 5/min/IP  (prevent email flooding)
 *   POST /auth/magic-link/verify   — 10/min/IP
 *   PATCH /users/me/password       — 5/min/user (account takeover defense)
 *   POST /auth/password-reset/request — 5/min/IP
 *   POST /auth/password-reset/verify  — 10/min/IP
 *   POST /auth/2fa/enable          — 5/min/user
 *   POST /auth/2fa/verify          — 10/min/IP, lock 15 min after 3 fails (§14.3)
 *   POST /auth/2fa/recovery        — 5/min/IP
 *   POST /webhooks/*               — 60/min/IP (webhook receiver, §11.5.4)
 *
 * IMPLEMENTATION NOTE:
 *   This module provides fixed-window in-memory counters. In a multi-instance
 *   deployment, back the counters with Redis (same RateLimitWindow interface,
 *   different concrete store). No interface change is needed — replace the
 *   AuthRateLimiter concrete class with a Redis-backed implementation at DI
 *   wiring time.
 *
 * KNOWN LIMITATION (documented in security-review.md §11):
 *   IP-based limiting is best-effort behind a CDN/load-balancer. The true
 *   client IP must be extracted from X-Forwarded-For using a trusted proxy
 *   allowlist. The `extractIp` helper below does this; operators MUST
 *   configure TRUSTED_PROXY_HOPS in the environment.
 */

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface RateWindow {
  windowSeconds: number;
  limit:         number;
}

export interface RateLimitOutcome {
  ok:                  boolean;
  exceeded?:           RateWindow;
  retryAfterSeconds?:  number;
}

// ---------------------------------------------------------------------------
// Defined limits (all limits are documented here as the single source of truth)
// ---------------------------------------------------------------------------

/** POST /auth/login — IP limit. */
export const LOGIN_IP_LIMIT:     RateWindow[] = [{ windowSeconds: 60,     limit: 20  }];
/** POST /auth/login — per authenticated user (keyed by email). */
export const LOGIN_USER_LIMIT:   RateWindow[] = [{ windowSeconds: 60,     limit: 20  },
                                                  { windowSeconds: 3_600,  limit: 60  }];
/** POST /auth/register — IP limit. */
export const REGISTER_IP_LIMIT:  RateWindow[] = [{ windowSeconds: 60,     limit: 10  }];
/** POST /auth/magic-link/request — IP limit (prevent email flood). */
export const MAGIC_LINK_REQUEST_IP_LIMIT: RateWindow[] = [{ windowSeconds: 60, limit: 5 }];
/** POST /auth/magic-link/verify — IP limit. */
export const MAGIC_LINK_VERIFY_IP_LIMIT:  RateWindow[] = [{ windowSeconds: 60, limit: 10 }];
/** POST /auth/password-reset/request — IP limit. */
export const PWRESET_REQUEST_IP_LIMIT: RateWindow[] = [{ windowSeconds: 60, limit: 5 }];
/** POST /auth/password-reset/verify — IP limit. */
export const PWRESET_VERIFY_IP_LIMIT:  RateWindow[] = [{ windowSeconds: 60, limit: 10 }];
/** PATCH /users/me/password — per-user limit. */
export const CHANGE_PASSWORD_USER_LIMIT: RateWindow[] = [{ windowSeconds: 60, limit: 5 }];
/** POST /auth/2fa/enable — per-user limit. */
export const TOTP_ENABLE_USER_LIMIT: RateWindow[] = [{ windowSeconds: 60, limit: 5 }];
/** POST /auth/2fa/verify — IP limit. Failures trigger 15-min lockout (see TotpLockoutStore). */
export const TOTP_VERIFY_IP_LIMIT: RateWindow[] = [{ windowSeconds: 60, limit: 10 }];
/** POST /auth/2fa/recovery — IP limit. */
export const TOTP_RECOVERY_IP_LIMIT: RateWindow[] = [{ windowSeconds: 60, limit: 5 }];
/** POST /webhooks/* — IP limit (Rules §11.5.4). */
export const WEBHOOK_IP_LIMIT: RateWindow[] = [{ windowSeconds: 60, limit: 60 }];
/** General authenticated-user limit (Rules §11.5.4: 1000/hour/user). */
export const GENERAL_USER_LIMIT: RateWindow[] = [{ windowSeconds: 3_600, limit: 1_000 }];

// ---------------------------------------------------------------------------
// Core fixed-window limiter (in-memory; replace store for Redis in prod)
// ---------------------------------------------------------------------------

/**
 * Fixed-window rate limiter.
 *
 * @example
 * const limiter = new AuthRateLimiter(LOGIN_IP_LIMIT);
 * const result  = limiter.check(clientIp);
 * if (!result.ok) throw new AppError('RATE_LIMITED', { retryAfterSeconds: result.retryAfterSeconds });
 */
export class AuthRateLimiter {
  readonly #history = new Map<string, number[]>();

  constructor(private readonly windows: RateWindow[]) {}

  /**
   * Records this request and returns whether it is within all limits.
   * A rejected call is NOT recorded (does not count toward the window).
   */
  check(key: string, now: number = Date.now()): RateLimitOutcome {
    const history = this.#history.get(key) ?? [];
    const maxMs   = Math.max(...this.windows.map((w) => w.windowSeconds)) * 1_000;
    const pruned  = history.filter((t) => now - t < maxMs);

    for (const window of this.windows) {
      const windowMs     = window.windowSeconds * 1_000;
      const countInWindow = pruned.filter((t) => now - t < windowMs).length;
      if (countInWindow >= window.limit) {
        const oldest          = pruned.filter((t) => now - t < windowMs)[0]!;
        const retryAfterSeconds = Math.ceil((oldest + windowMs - now) / 1_000);
        this.#history.set(key, pruned);
        return { ok: false, exceeded: window, retryAfterSeconds };
      }
    }

    pruned.push(now);
    this.#history.set(key, pruned);
    return { ok: true };
  }

  /** Flush all counters for a key (e.g. on successful login to reset IP lockout). */
  reset(key: string): void {
    this.#history.delete(key);
  }
}

// ---------------------------------------------------------------------------
// TOTP failure lockout (3 consecutive failures → 15-minute lockout, §14.3)
// ---------------------------------------------------------------------------

/**
 * Tracks consecutive TOTP verification failures per key (IP or user_id).
 * Three consecutive failures engage a 15-minute lockout (PRD §14.3).
 *
 * @example
 * const lockout = new TotpLockoutStore();
 * if (lockout.isLocked(ip)) throw new AppError('TOTP_LOCKED');
 * const ok = verifyTotpCode(code, secret);
 * if (ok) { lockout.reset(ip); }
 * else    { lockout.recordFailure(ip); }
 */
export class TotpLockoutStore {
  static readonly MAX_FAILURES   = 3;
  static readonly LOCKOUT_MS     = 15 * 60 * 1_000; // 15 minutes

  readonly #failures   = new Map<string, number>();   // key → consecutive failure count
  readonly #lockedAt   = new Map<string, number>();   // key → lockout start (epoch ms)

  isLocked(key: string, now: number = Date.now()): boolean {
    const lockedAt = this.#lockedAt.get(key);
    if (lockedAt === undefined) return false;
    if (now - lockedAt >= TotpLockoutStore.LOCKOUT_MS) {
      // Lockout expired — clear it
      this.#lockedAt.delete(key);
      this.#failures.delete(key);
      return false;
    }
    return true;
  }

  /** Returns seconds remaining until the lockout expires, or 0 if not locked. */
  lockoutRemainingSeconds(key: string, now: number = Date.now()): number {
    const lockedAt = this.#lockedAt.get(key);
    if (lockedAt === undefined) return 0;
    const remaining = Math.ceil((lockedAt + TotpLockoutStore.LOCKOUT_MS - now) / 1_000);
    return Math.max(0, remaining);
  }

  recordFailure(key: string, now: number = Date.now()): void {
    const count = (this.#failures.get(key) ?? 0) + 1;
    this.#failures.set(key, count);
    if (count >= TotpLockoutStore.MAX_FAILURES) {
      this.#lockedAt.set(key, now);
    }
  }

  reset(key: string): void {
    this.#failures.delete(key);
    this.#lockedAt.delete(key);
  }
}

// ---------------------------------------------------------------------------
// IP extraction from request (trusted proxy support)
// ---------------------------------------------------------------------------

/**
 * Extracts the true client IP from an HTTP request.
 *
 * Uses X-Forwarded-For, reading TRUSTED_PROXY_HOPS hops from the right
 * (the rightmost entries are set by trusted proxies; leftmost may be spoofed).
 *
 * TRUSTED_PROXY_HOPS defaults to 1 (one CDN/load-balancer in front of app).
 * Set to 0 in local dev (no proxy).
 *
 * @example
 * // X-Forwarded-For: 203.0.113.5, 10.0.0.1 (CDN added 10.0.0.1)
 * // TRUSTED_PROXY_HOPS=1 → returns '203.0.113.5'
 */
export function extractClientIp(
  xff:        string | string[] | undefined,
  remoteAddr: string | undefined,
  trustedHops: number = parseInt(process.env['TRUSTED_PROXY_HOPS'] ?? '1', 10),
): string {
  const xffStr = Array.isArray(xff) ? xff.join(', ') : (xff ?? '');
  if (!xffStr) return remoteAddr ?? 'unknown';

  const ips = xffStr.split(',').map((ip) => ip.trim()).filter(Boolean);
  // Drop the last `trustedHops` entries (added by trusted proxies)
  const candidateIndex = ips.length - 1 - trustedHops;
  return candidateIndex >= 0 ? (ips[candidateIndex] ?? remoteAddr ?? 'unknown') : (remoteAddr ?? 'unknown');
}
