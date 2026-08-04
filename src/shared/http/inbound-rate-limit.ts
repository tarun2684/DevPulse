/**
 * inbound-rate-limit.ts — Per-membership rate limiter for inbound API
 * endpoints (PRD §4.7).
 *
 * Manager NL Query (POST /workspaces/:wsId/nl-query) is the highest-risk,
 * highest-cost individual-data endpoint in the product (Rules §4.8) — every
 * call invokes an LLM and may surface individual developer data. This
 * limiter enforces both a short burst limit and a daily ceiling per manager
 * membership, independent of AiGateService's workspace-level daily cost cap.
 *
 * Two fixed windows per membership_id (Rules §11.5.4 precedent — auth
 * endpoints use a similar per-window-count pattern):
 *   - 10 requests / 60 seconds  (burst)
 *   - 50 requests / 24 hours    (daily ceiling)
 *
 * In-memory only — counters reset on process restart. Acceptable for a
 * single-instance deployment (Rules §10.1); a multi-instance deployment
 * would back this with Redis without changing the interface below.
 */

export interface RateLimitWindow {
  /** Window length in seconds. */
  windowSeconds: number;
  /** Max requests allowed within the window. */
  limit: number;
}

export interface RateLimitResult {
  ok: boolean;
  /** The window that was exceeded, if any. */
  exceeded?: RateLimitWindow;
  /** Seconds until the exceeded window's oldest entry expires. */
  retryAfterSeconds?: number;
}

/** NL query limits per manager membership (PRD §4.7 — "strict rate limiting"). */
export const NL_QUERY_RATE_LIMITS: RateLimitWindow[] = [
  { windowSeconds: 60, limit: 10 },
  { windowSeconds: 86_400, limit: 50 },
];

/**
 * Fixed-window counter per (key, windowSeconds). Each call to `check()`
 * records the request timestamp and evaluates all configured windows.
 *
 * @example
 * const limiter = new InboundRateLimiter(NL_QUERY_RATE_LIMITS);
 * const result = limiter.check(managerMembershipId);
 * if (!result.ok) {
 *   throw new AppError('RATE_LIMITED', {
 *     limit: result.exceeded!.limit,
 *     windowSeconds: result.exceeded!.windowSeconds,
 *     retryAfterSeconds: result.retryAfterSeconds,
 *   });
 * }
 */
export class InboundRateLimiter {
  /** key -> sorted ascending timestamps (epoch ms) of recent requests. */
  #history = new Map<string, number[]>();

  constructor(private readonly windows: RateLimitWindow[]) {}

  /**
   * Records this request and checks all windows. Returns `{ ok: false }`
   * WITHOUT recording the request if any window is already at its limit —
   * a rejected call does not itself count toward the limit.
   */
  check(key: string, now: number = Date.now()): RateLimitResult {
    const timestamps = this.#history.get(key) ?? [];
    const maxWindowMs = Math.max(...this.windows.map((w) => w.windowSeconds)) * 1_000;

    // Drop entries older than the largest configured window.
    const pruned = timestamps.filter((t) => now - t < maxWindowMs);

    for (const window of this.windows) {
      const windowMs = window.windowSeconds * 1_000;
      const countInWindow = pruned.filter((t) => now - t < windowMs).length;
      if (countInWindow >= window.limit) {
        const oldestInWindow = pruned.filter((t) => now - t < windowMs)[0]!;
        const retryAfterSeconds = Math.ceil((oldestInWindow + windowMs - now) / 1_000);
        this.#history.set(key, pruned);
        return { ok: false, exceeded: window, retryAfterSeconds };
      }
    }

    pruned.push(now);
    this.#history.set(key, pruned);
    return { ok: true };
  }
}
