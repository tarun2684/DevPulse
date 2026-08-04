/**
 * totp-challenge.store.ts — Short-lived challenge token store for 2FA login.
 *
 * PRD §14.3 — when a user with 2FA enabled successfully verifies their password,
 * the login endpoint does NOT issue a session cookie. Instead it issues a
 * `challengeToken` that the client must present to POST /auth/login/2fa
 * (or /auth/login/2fa/recovery) to complete authentication.
 *
 * Design:
 *   - Token: 32 random bytes as base64url (opaque, never stored in DB)
 *   - TTL:   5 minutes (enough for the user to pick up their phone)
 *   - State: in-memory Map; safe for single-instance deployments.
 *            For multi-instance: replace with a Redis-backed implementation.
 *
 * Security:
 *   - Challenge tokens are single-use. consume() deletes the entry.
 *   - Expired entries are pruned lazily on each lookup.
 */

import crypto from 'node:crypto';
import type { UserId } from '../../shared/types/branded.js';

export interface ChallengeEntry {
  userId:    UserId;
  expiresAt: number; // epoch ms
  /** remember_me flag carried forward from the initial login body. */
  rememberMe: boolean;
  ip?:        string;
  userAgent?: string;
}

/** 5-minute challenge window. */
const CHALLENGE_TTL_MS = 5 * 60 * 1_000;

export class TotpChallengeStore {
  readonly #store = new Map<string, ChallengeEntry>();

  /**
   * Issues a new challenge token for the given user.
   * Returns the raw (unhashed) challenge token that must be sent to the client.
   */
  issue(
    userId:    UserId,
    opts: { rememberMe?: boolean; ip?: string; userAgent?: string } = {},
  ): string {
    const token     = crypto.randomBytes(32).toString('base64url');
    const expiresAt = Date.now() + CHALLENGE_TTL_MS;

    this.#store.set(token, {
      userId,
      expiresAt,
      rememberMe: opts.rememberMe ?? false,
      ip:         opts.ip,
      userAgent:  opts.userAgent,
    });

    return token;
  }

  /**
   * Retrieves and removes the challenge entry for a token.
   * Returns null when the token is not found or has expired.
   * Single-use: successful consume() deletes the entry.
   */
  consume(token: string): ChallengeEntry | null {
    const entry = this.#store.get(token);
    this.#store.delete(token); // always remove — prevents replay even on expired

    if (!entry) return null;
    if (Date.now() > entry.expiresAt) return null;

    return entry;
  }

  /** Removes all expired entries (called periodically or on startup). */
  prune(): void {
    const now = Date.now();
    for (const [token, entry] of this.#store) {
      if (now > entry.expiresAt) this.#store.delete(token);
    }
  }
}
