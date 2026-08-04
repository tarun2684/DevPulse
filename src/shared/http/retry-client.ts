/**
 * RetryClient — shared HTTP wrapper with exponential backoff and jitter.
 *
 * Rules §8.5.1: GitHub, GitLab, Stripe, LLM provider, and email calls MUST
 *               go through this wrapper.
 * Rules §11.5.2: HTTP requests to user-supplied or webhook-body URLs are
 *               FORBIDDEN.  All callers of RetryClient MUST use hardcoded
 *               base URLs, never values derived from user input.
 *
 * Circuit-breaker semantics:
 *   The circuit opens after `circuitBreakerThreshold` consecutive failures
 *   within a sliding window.  When open, requests fail immediately with
 *   PLATFORM_API_ERROR without hitting the network.  The circuit half-opens
 *   after `circuitResetMs` milliseconds to allow one probe request.
 *
 * Retry rules:
 *   - 4xx (except 429): do NOT retry — these are client errors.
 *   - 429 (rate limit):  retry with Retry-After header or default backoff.
 *   - 5xx / network:     retry with exponential backoff + jitter.
 *   - Max retries:       configurable, default 3.
 */

import { AppError } from '../errors/codes.js';

export interface RetryClientOptions {
  maxRetries?:             number;  // default 3
  baseDelayMs?:            number;  // default 500 ms
  maxDelayMs?:             number;  // default 30 000 ms
  circuitBreakerThreshold?: number; // default 5 consecutive failures
  circuitResetMs?:         number;  // default 60 000 ms (1 min)
}

interface CircuitState {
  failures:    number;
  openedAt:    number | null;   // epoch ms when circuit opened; null = closed
}

export class RetryClient {
  private readonly maxRetries:              number;
  private readonly baseDelayMs:             number;
  private readonly maxDelayMs:              number;
  private readonly circuitBreakerThreshold: number;
  private readonly circuitResetMs:          number;
  private readonly circuits = new Map<string, CircuitState>();

  constructor(opts: RetryClientOptions = {}) {
    this.maxRetries              = opts.maxRetries              ?? 3;
    this.baseDelayMs             = opts.baseDelayMs             ?? 500;
    this.maxDelayMs              = opts.maxDelayMs              ?? 30_000;
    this.circuitBreakerThreshold = opts.circuitBreakerThreshold ?? 5;
    this.circuitResetMs          = opts.circuitResetMs          ?? 60_000;
  }

  /**
   * Makes an HTTP request with retry/backoff/circuit-breaker.
   *
   * `circuitKey` groups related requests for the circuit breaker
   * (e.g. 'github-api', 'gitlab-api').  All requests with the same
   * circuitKey share a failure counter and open/close state.
   *
   * @example
   * const res = await retryClient.fetch(
   *   'https://api.github.com/user',
   *   { headers: { Authorization: `Bearer ${token}` } },
   *   'github-api',
   * );
   */
  async fetch(
    url:        string,
    init:       RequestInit = {},
    circuitKey: string      = 'default',
  ): Promise<Response> {
    this.#checkCircuit(circuitKey);

    let attempt = 0;

    while (attempt <= this.maxRetries) {
      let res: Response;
      try {
        res = await globalThis.fetch(url, init);
      } catch (networkErr) {
        this.#recordFailure(circuitKey);
        if (attempt >= this.maxRetries) {
          throw new AppError('PLATFORM_API_ERROR', {
            url,
            reason: (networkErr as Error).message,
          });
        }
        await this.#sleep(this.#backoffMs(attempt));
        attempt++;
        continue;
      }

      if (res.ok) {
        this.#recordSuccess(circuitKey);
        return res;
      }

      // 4xx client errors (except 429): do not retry
      if (res.status >= 400 && res.status < 500 && res.status !== 429) {
        this.#recordSuccess(circuitKey); // token revoked is the platform's correct response
        return res;
      }

      // 429 or 5xx: retry
      this.#recordFailure(circuitKey);
      if (attempt >= this.maxRetries) return res;

      const retryAfterMs = this.#parseRetryAfter(res) ?? this.#backoffMs(attempt);
      await this.#sleep(retryAfterMs);
      attempt++;
    }

    // Unreachable — makes TypeScript happy
    throw new AppError('INTERNAL_ERROR', { reason: 'retry loop exhausted without returning' });
  }

  // ── Circuit breaker helpers ───────────────────────────────────────────────

  #checkCircuit(key: string): void {
    const state = this.circuits.get(key);
    if (!state?.openedAt) return;

    const elapsed = Date.now() - state.openedAt;
    if (elapsed < this.circuitResetMs) {
      throw new AppError('PLATFORM_API_ERROR', {
        reason:     'Circuit breaker open — too many consecutive failures.',
        circuitKey: key,
        retryAfterMs: this.circuitResetMs - elapsed,
      });
    }
    // Half-open: allow one probe through (failures counter stays but openedAt cleared)
    state.openedAt = null;
  }

  #recordSuccess(key: string): void {
    this.circuits.set(key, { failures: 0, openedAt: null });
  }

  #recordFailure(key: string): void {
    const state = this.circuits.get(key) ?? { failures: 0, openedAt: null };
    state.failures++;
    if (state.failures >= this.circuitBreakerThreshold) {
      state.openedAt = Date.now();
    }
    this.circuits.set(key, state);
  }

  // ── Backoff / sleep helpers ───────────────────────────────────────────────

  #backoffMs(attempt: number): number {
    const exponential = this.baseDelayMs * 2 ** attempt;
    const jitter      = Math.random() * this.baseDelayMs;
    return Math.min(exponential + jitter, this.maxDelayMs);
  }

  #parseRetryAfter(res: Response): number | null {
    const header = res.headers.get('Retry-After');
    if (!header) return null;
    const seconds = Number(header);
    if (!Number.isNaN(seconds)) return seconds * 1_000;
    const date = Date.parse(header);
    if (!Number.isNaN(date)) return Math.max(0, date - Date.now());
    return null;
  }

  #sleep(ms: number): Promise<void> {
    return new Promise(resolve => setTimeout(resolve, ms));
  }
}
