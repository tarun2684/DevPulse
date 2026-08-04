/**
 * token-bucket.ts — Per-integration sliding-window token bucket rate limiter.
 *
 * PRD §2.3: "Backfill uses incremental API fetching to stay within platform
 * rate limits."
 *
 * GitHub REST API limits:   5 000 requests / hour per token (authenticated)
 * GitLab API limits:        ~2 000 requests / hour per token (conservative)
 *
 * Algorithm: Sliding window (not fixed window).
 * Each token represents one API request.  Tokens refill continuously at
 * `capacity / windowMs` tokens per millisecond.  Callers call `consume()`
 * before each request; if no tokens are available, `consume()` returns the
 * number of milliseconds to wait before retrying.
 *
 * The bucket state can be serialized to/from plain objects so it can be
 * persisted to the backfill_jobs table (rate_limit_requests_used,
 * rate_limit_window_reset_at) and reconstructed after a worker restart.
 *
 * Thread safety: JavaScript is single-threaded per process; no mutex needed.
 * Cross-worker coordination: persist state to DB after each page batch.
 * The backfill worker writes `rate_limit_requests_used` + `window_reset_at`
 * to backfill_jobs after every page, so a restarted worker can call
 * `TokenBucket.fromPersistedState()` to avoid over-consuming the quota.
 */

export interface TokenBucketState {
  /** Platform that owns this token. */
  platform:       'github' | 'gitlab';
  /** Vault reference of the integration token (used as the bucket key). */
  integrationId:  string;
  /** Maximum requests in the rate-limit window (GitHub: 5000, GitLab: 2000). */
  capacity:       number;
  /** Length of the rate-limit window in milliseconds (default: 3 600 000 = 1 hour). */
  windowMs:       number;
  /** Fractional tokens currently available (0 to capacity). */
  tokensAvailable: number;
  /** Timestamp (epoch ms) of the last token refill. */
  lastRefillAt:   number;
}

export interface PersistedRateLimitState {
  requestsUsed:    number;
  windowResetAt:   Date | null;
}

/** Rate limits by platform (conservative to leave headroom). */
export const RATE_LIMITS: Record<'github' | 'gitlab', { capacity: number; windowMs: number }> = {
  github: { capacity: 4_500, windowMs: 3_600_000 },  // 4500/hr (buffer below 5000)
  gitlab: { capacity: 1_800, windowMs: 3_600_000 },  // 1800/hr (buffer below ~2000)
};

export class TokenBucket {
  private state: TokenBucketState;

  constructor(state: TokenBucketState) {
    this.state = { ...state };
  }

  // ---------------------------------------------------------------------------
  // Factory
  // ---------------------------------------------------------------------------

  /** Creates a full bucket for a new backfill (no prior state). */
  static create(platform: 'github' | 'gitlab', integrationId: string): TokenBucket {
    const limits = RATE_LIMITS[platform];
    return new TokenBucket({
      platform,
      integrationId,
      capacity:        limits.capacity,
      windowMs:        limits.windowMs,
      tokensAvailable: limits.capacity,   // start full
      lastRefillAt:    Date.now(),
    });
  }

  /**
   * Reconstructs a bucket from state persisted to backfill_jobs.
   * Used when a worker picks up an interrupted backfill.
   *
   * @example
   * const bucket = TokenBucket.fromPersistedState('github', integrationId, {
   *   requestsUsed: 1200,
   *   windowResetAt: new Date('2026-06-06T10:00:00Z'),
   * });
   */
  static fromPersistedState(
    platform:      'github' | 'gitlab',
    integrationId: string,
    persisted:     PersistedRateLimitState,
  ): TokenBucket {
    const limits = RATE_LIMITS[platform];
    const now    = Date.now();

    let tokensAvailable: number;
    let lastRefillAt:    number;

    if (persisted.windowResetAt && persisted.windowResetAt.getTime() > now) {
      // Still within the same rate-limit window — use persisted consumption
      tokensAvailable = Math.max(0, limits.capacity - persisted.requestsUsed);
      lastRefillAt    = persisted.windowResetAt.getTime() - limits.windowMs;
    } else {
      // Window has reset (or unknown) — assume full capacity
      tokensAvailable = limits.capacity;
      lastRefillAt    = now;
    }

    return new TokenBucket({
      platform,
      integrationId,
      capacity:  limits.capacity,
      windowMs:  limits.windowMs,
      tokensAvailable,
      lastRefillAt,
    });
  }

  // ---------------------------------------------------------------------------
  // Core operations
  // ---------------------------------------------------------------------------

  /**
   * Attempts to consume `count` tokens.
   *
   * Returns `{ ok: true, waitMs: 0 }` when tokens are available.
   * Returns `{ ok: false, waitMs: N }` when the caller must wait N ms.
   *
   * @example
   * const result = bucket.consume(1);
   * if (!result.ok) {
   *   await sleep(result.waitMs);
   * }
   */
  consume(count: number = 1): { ok: boolean; waitMs: number } {
    this.#refill();

    if (this.state.tokensAvailable >= count) {
      this.state.tokensAvailable -= count;
      return { ok: true, waitMs: 0 };
    }

    // Not enough tokens — compute wait time for `count` tokens to refill
    const deficit   = count - this.state.tokensAvailable;
    const refillRate = this.state.capacity / this.state.windowMs; // tokens/ms
    const waitMs     = Math.ceil(deficit / refillRate);

    return { ok: false, waitMs };
  }

  /**
   * Waits until `count` tokens are available, then consumes them.
   * This is the main entry point for the backfill worker.
   *
   * @example
   * await bucket.acquireOrWait(1);  // waits if rate limited, then proceeds
   * const res = await client.fetch(url);
   */
  async acquireOrWait(count: number = 1): Promise<void> {
    const result = this.consume(count);
    if (result.ok) return;
    await this.#sleep(result.waitMs);
    // After sleeping, try once more (refill will have happened)
    this.consume(count);
  }

  /**
   * Notifies the bucket of a 429 response from the platform.
   * Forces all tokens to zero and sets the wait time based on the
   * Retry-After header (or a default backoff).
   *
   * @param retryAfterMs  Value from Retry-After header in milliseconds.
   *                      Pass 0 when header is absent — bucket will default to
   *                      the remaining window time.
   */
  handle429(retryAfterMs: number = 0): void {
    this.state.tokensAvailable = 0;

    if (retryAfterMs > 0) {
      // Freeze the refill timer — no tokens will be added until the wait elapses
      this.state.lastRefillAt = Date.now() + retryAfterMs - this.state.windowMs;
    } else {
      // Default: drain for half the window
      this.state.lastRefillAt = Date.now() - this.state.windowMs / 2;
    }
  }

  /**
   * Updates the bucket based on X-RateLimit-Remaining and X-RateLimit-Reset
   * headers returned by GitHub.  More accurate than the local token-bucket math.
   *
   * @param remaining  Value of X-RateLimit-Remaining header.
   * @param resetEpoch Value of X-RateLimit-Reset header (Unix epoch seconds).
   */
  syncFromHeaders(remaining: number, resetEpoch: number): void {
    this.state.tokensAvailable = remaining;
    // Compute lastRefillAt such that the bucket refills correctly by resetEpoch
    const resetMs = resetEpoch * 1_000;
    this.state.lastRefillAt = resetMs - this.state.windowMs;
  }

  // ---------------------------------------------------------------------------
  // State serialization (for persisting to DB)
  // ---------------------------------------------------------------------------

  /**
   * Returns the state to persist in backfill_jobs for resumability.
   */
  toPersistedState(): PersistedRateLimitState {
    this.#refill();
    const requestsUsed   = this.state.capacity - Math.floor(this.state.tokensAvailable);
    const windowResetAt  = new Date(this.state.lastRefillAt + this.state.windowMs);
    return { requestsUsed: Math.max(0, requestsUsed), windowResetAt };
  }

  /** Returns the current number of available tokens (for logging/debugging). */
  get available(): number {
    this.#refill();
    return Math.floor(this.state.tokensAvailable);
  }

  // ---------------------------------------------------------------------------
  // Private helpers
  // ---------------------------------------------------------------------------

  /** Refills tokens proportionally based on elapsed time since last refill. */
  #refill(): void {
    const now       = Date.now();
    const elapsedMs = now - this.state.lastRefillAt;
    if (elapsedMs <= 0) return;

    const refillRate  = this.state.capacity / this.state.windowMs;
    const newTokens   = elapsedMs * refillRate;
    this.state.tokensAvailable = Math.min(
      this.state.capacity,
      this.state.tokensAvailable + newTokens,
    );
    this.state.lastRefillAt = now;
  }

  #sleep(ms: number): Promise<void> {
    return new Promise(resolve => setTimeout(resolve, Math.max(0, ms)));
  }
}
