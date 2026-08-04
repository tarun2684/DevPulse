/**
 * SessionsRepository — creates and manages auth sessions.
 *
 * Token storage pattern (Rules §11.3.4):
 *   - Application generates 32 random bytes → base64url (raw token, never stored)
 *   - SHA-256 hex digest is stored in sessions.token_hash
 *   - Raw token travels only in the Set-Cookie header (web) or response body (mobile)
 *
 * Imported by invitations.service.ts — the interface MUST satisfy the
 * createSession(userId, tx) → Promise<string> contract expected there.
 */

import crypto              from 'node:crypto';
import type { DatabaseClient } from '../../shared/db/types.js';
import type { UserId }         from '../../shared/types/branded.js';

/** Session TTL constants (PRD §14.1, Rules §11.3.4). */
export const SESSION_TTL_DEFAULT_MS    = 7  * 24 * 60 * 60 * 1000; // 7 days
export const SESSION_TTL_REMEMBER_MS   = 30 * 24 * 60 * 60 * 1000; // 30 days (remember me)
/** Don't write a touch query more often than this to reduce DB writes. */
export const SESSION_TOUCH_DEBOUNCE_MS = 60 * 1000;                 // 60 seconds

// ---------------------------------------------------------------------------
// Row types
// ---------------------------------------------------------------------------

export interface SessionRow {
  id:               string;
  user_id:          UserId;
  expires_at:       Date;
  last_active:      Date;
  device_label:     string | null;
  ip:               string | null;
  user_agent:       string | null;
  parsed_platform:  string | null;
  parsed_location:  string | null;
  remember_me:      boolean;
  created_at:       Date;
}

export interface SessionListRow extends SessionRow {
  revoked_at: Date | null;
}

// ---------------------------------------------------------------------------
// Platform parser (best-effort, no external dependency)
// ---------------------------------------------------------------------------

/**
 * Derives a coarse platform label from the User-Agent string.
 * Returns one of: 'ios' | 'android' | 'web' | 'api' | 'unknown'.
 */
export function parsePlatform(userAgent: string | null | undefined): string {
  if (!userAgent) return 'unknown';
  const ua = userAgent.toLowerCase();
  if (/iphone|ipad|ipod/.test(ua))     return 'ios';
  if (/android/.test(ua))              return 'android';
  if (/mozilla|chrome|safari|firefox|edge|opera/.test(ua)) return 'web';
  // Likely a programmatic client (curl, axios, etc.)
  return 'api';
}

/**
 * Returns a privacy-masked IP: last two octets replaced with '*'.
 * e.g. 192.168.10.55 → '192.168.*.*'
 * IPv6 addresses: last 4 groups masked.
 */
export function maskIp(ip: string | null | undefined): string | null {
  if (!ip) return null;
  // IPv4
  const v4 = ip.match(/^(\d{1,3}\.\d{1,3})\.\d{1,3}\.\d{1,3}$/);
  if (v4) return `${v4[1]}.*.*`;
  // IPv6 — mask last 4 groups (64-bit host part)
  const parts = ip.split(':');
  if (parts.length >= 4) {
    const prefix = parts.slice(0, Math.ceil(parts.length / 2)).join(':');
    return `${prefix}:*:*:*:*`;
  }
  return ip; // fallback — don't crash on exotic formats
}

// ---------------------------------------------------------------------------
// Repository
// ---------------------------------------------------------------------------

export class SessionsRepository {
  constructor(private readonly db: DatabaseClient) {}

  /**
   * Creates a new session and returns the RAW (un-hashed) token.
   * The raw token must be placed in the response and not stored anywhere.
   * Satisfies the invitations.service.ts contract.
   *
   * @example
   * const rawToken = await sessionsRepo.createSession(userId, tx, { rememberMe: true });
   * res.cookie('devpulse_session', rawToken, { httpOnly: true, ... });
   */
  async createSession(
    userId: UserId,
    tx:     DatabaseClient,
    opts?: {
      rememberMe?:   boolean;
      deviceLabel?:  string;
      ip?:           string;
      userAgent?:    string;
      location?:     string;
    },
  ): Promise<string> {
    const rawToken       = crypto.randomBytes(32).toString('base64url');
    const tokenHash      = crypto.createHash('sha256').update(rawToken).digest('hex');
    const rememberMe     = opts?.rememberMe ?? false;
    const ttlMs          = rememberMe ? SESSION_TTL_REMEMBER_MS : SESSION_TTL_DEFAULT_MS;
    const expiresAt      = new Date(Date.now() + ttlMs);
    const parsedPlatform = parsePlatform(opts?.userAgent);

    await tx.query(
      `INSERT INTO sessions
         (user_id, token_hash, expires_at, device_label, ip, user_agent,
          parsed_platform, parsed_location, remember_me)
       VALUES ($1::uuid, $2::text, $3::timestamptz, $4::text, $5::inet, $6::text,
               $7::text, $8::text, $9::boolean)`,
      [
        userId,
        tokenHash,
        expiresAt,
        opts?.deviceLabel ?? null,
        opts?.ip   ?? null,
        opts?.userAgent ?? null,
        parsedPlatform,
        opts?.location ?? null,
        rememberMe,
      ],
    );

    return rawToken;
  }

  /**
   * Finds an active, non-expired, non-revoked session by token hash.
   * Returns null for any invalid/expired/revoked state — all → UNAUTHENTICATED.
   *
   * Note: expiry is checked in SQL so the DB handles the comparison in UTC.
   * The caller (AuthGuard) additionally enforces idle-expiry based on last_active.
   */
  async findActiveByTokenHash(
    tokenHash: string,
    client:    DatabaseClient = this.db,
  ): Promise<SessionRow | null> {
    const { rows } = await client.query<SessionRow>(
      `SELECT id, user_id, expires_at, last_active, device_label, ip, user_agent,
              parsed_platform, parsed_location, remember_me, created_at
       FROM sessions
       WHERE token_hash = $1::text
         AND revoked_at IS NULL
         AND expires_at  > now()`,
      [tokenHash],
    );
    return rows[0] ?? null;
  }

  /**
   * Lists all active (not revoked, not expired) sessions for a user,
   * sorted by last_active DESC.
   */
  async findAllActiveForUser(
    userId: UserId,
    client: DatabaseClient = this.db,
  ): Promise<SessionListRow[]> {
    const { rows } = await client.query<SessionListRow>(
      `SELECT id, user_id, expires_at, last_active, device_label, ip, user_agent,
              parsed_platform, parsed_location, remember_me, created_at, revoked_at
       FROM sessions
       WHERE user_id   = $1::uuid
         AND revoked_at IS NULL
         AND expires_at  > now()
       ORDER BY last_active DESC`,
      [userId],
    );
    return rows;
  }

  /**
   * Revokes a single session scoped by user_id.
   * Returns true if a row was updated, false if already revoked or not owned by user.
   */
  async revoke(
    sessionId: string,
    userId:    UserId,
    tx:        DatabaseClient,
  ): Promise<boolean> {
    const { rows } = await tx.query<{ id: string }>(
      `UPDATE sessions
       SET revoked_at = now()
       WHERE id       = $1::uuid
         AND user_id  = $2::uuid
         AND revoked_at IS NULL
       RETURNING id`,
      [sessionId, userId],
    );
    return rows.length > 0;
  }

  /**
   * Revokes all sessions for a user EXCEPT the current session.
   * Used by "Sign out all other devices" and security-triggered revocations
   * where the active session should be preserved (e.g. 2FA enable/disable).
   * Returns the count of revoked rows.
   */
  async revokeOthersForUser(
    userId:           UserId,
    currentSessionId: string,
    tx:               DatabaseClient,
  ): Promise<number> {
    const { rowCount } = await tx.query(
      `UPDATE sessions
       SET revoked_at = now()
       WHERE user_id    = $1::uuid
         AND id        != $2::uuid
         AND revoked_at IS NULL
         AND expires_at  > now()`,
      [userId, currentSessionId],
    );
    return rowCount ?? 0;
  }

  /**
   * Revokes ALL active sessions for a user (no exclusion).
   * Used by password reset (all sessions including current invalidated)
   * and PATCH /auth/password flows.
   * Returns the count of revoked rows.
   */
  async revokeAllForUser(userId: UserId, tx: DatabaseClient): Promise<number> {
    const { rowCount } = await tx.query(
      `UPDATE sessions
       SET revoked_at = now()
       WHERE user_id    = $1::uuid
         AND revoked_at IS NULL
         AND expires_at  > now()`,
      [userId],
    );
    return rowCount ?? 0;
  }

  /**
   * Updates last_active to now() for a session.
   * Debounced by the caller — only called when now() - last_active > 60s.
   */
  async touch(sessionId: string, client: DatabaseClient = this.db): Promise<void> {
    await client.query(
      `UPDATE sessions SET last_active = now()
       WHERE id = $1::uuid AND revoked_at IS NULL`,
      [sessionId],
    );
  }

  /**
   * Cleanup: deletes rows that are both revoked AND expired for more than 30 days.
   * Retains recent revoked rows for forensic value.
   * Called by the daily 'auth.session_cleanup' BullMQ job.
   * Returns the number of rows deleted.
   */
  async deleteStale(client: DatabaseClient = this.db): Promise<number> {
    const { rowCount } = await client.query(
      `DELETE FROM sessions
       WHERE expires_at < now() - INTERVAL '30 days'
         AND revoked_at IS NOT NULL`,
    );
    return rowCount ?? 0;
  }

  /** Hashes a raw token for lookup. Utility used by AuthGuard. */
  static hashToken(rawToken: string): string {
    return crypto.createHash('sha256').update(rawToken).digest('hex');
  }
}
