/**
 * session-management.test.ts — Module 14.4 release-blocking tests.
 *
 * Test groups:
 *   sm-01  Raw token stored as SHA-256 hash only — raw cannot be retrieved from DB
 *   sm-02  Revoke session A from session B — session A returns UNAUTHENTICATED
 *   sm-03  Password change invalidates all sessions
 *   sm-04  Idle session past 7-day window expires on next request
 *   sm-05  remember_me session honours 30-day absolute expiry (not 7-day idle)
 *   sm-06  Concurrent revocations on the same session are idempotent
 */

import { describe, it, expect, beforeEach, vi } from 'vitest';
import crypto from 'node:crypto';
import { SessionsRepository, parsePlatform, maskIp } from '../../src/modules/auth/sessions.repository.js';
import type { DatabaseClient } from '../../src/shared/db/types.js';
import type { UserId }         from '../../src/shared/types/branded.js';

// ---------------------------------------------------------------------------
// In-memory session store
// ---------------------------------------------------------------------------

interface StoredSession {
  id:               string;
  user_id:          string;
  token_hash:       string;
  device_label:     string | null;
  ip:               string | null;
  user_agent:       string | null;
  parsed_platform:  string | null;
  parsed_location:  string | null;
  remember_me:      boolean;
  created_at:       Date;
  last_active:      Date;
  expires_at:       Date;
  revoked_at:       Date | null;
}

let sessionStore: StoredSession[] = [];

function makeFakeDb(): DatabaseClient {
  return {
    async query(sql: string, params: unknown[] = []) {
      const s = sql.replace(/\s+/g, ' ').trim();

      // INSERT INTO sessions
      if (/^INSERT INTO sessions/i.test(s)) {
        const [userId, tokenHash, expiresAt, deviceLabel, ip, userAgent,
               parsedPlatform, parsedLocation, rememberMe] = params as [
          string, string, Date, string|null, string|null, string|null,
          string|null, string|null, boolean
        ];
        const now = new Date();
        const row: StoredSession = {
          id:               crypto.randomUUID(),
          user_id:          userId,
          token_hash:       tokenHash,
          device_label:     deviceLabel ?? null,
          ip:               ip ?? null,
          user_agent:       userAgent ?? null,
          parsed_platform:  parsedPlatform ?? null,
          parsed_location:  parsedLocation ?? null,
          remember_me:      rememberMe ?? false,
          created_at:       now,
          last_active:      now,
          expires_at:       expiresAt instanceof Date ? expiresAt : new Date(expiresAt as string),
          revoked_at:       null,
        };
        sessionStore.push(row);
        return { rows: [], rowCount: 1 };
      }

      // SELECT findActiveByTokenHash
      if (/SELECT id, user_id, expires_at, last_active, device_label, ip, user_agent,\s+parsed_platform, parsed_location, remember_me, created_at\s+FROM sessions\s+WHERE token_hash/i.test(s)) {
        const [tokenHash] = params as [string];
        const now = new Date();
        const row = sessionStore.find(r =>
          r.token_hash === tokenHash &&
          r.revoked_at === null &&
          r.expires_at > now,
        );
        return { rows: row ? [row] : [], rowCount: row ? 1 : 0 };
      }

      // SELECT findAllActiveForUser
      if (/SELECT id, user_id, expires_at, last_active, device_label, ip, user_agent,\s+parsed_platform, parsed_location, remember_me, created_at, revoked_at\s+FROM sessions\s+WHERE user_id/i.test(s)) {
        const [userId] = params as [string];
        const now = new Date();
        const rows = sessionStore.filter(r =>
          r.user_id === userId &&
          r.revoked_at === null &&
          r.expires_at > now,
        ).sort((a, b) => b.last_active.getTime() - a.last_active.getTime());
        return { rows, rowCount: rows.length };
      }

      // UPDATE sessions SET revoked_at ... WHERE id = $1 AND user_id = $2 (revoke single)
      if (/UPDATE sessions\s+SET revoked_at = now\(\)\s+WHERE id\s+=\s+\$1::uuid\s+AND user_id/i.test(s)) {
        const [sessionId, userId] = params as [string, string];
        const row = sessionStore.find(r =>
          r.id === sessionId && r.user_id === userId && r.revoked_at === null,
        );
        if (row) row.revoked_at = new Date();
        return { rows: row ? [{ id: row.id }] : [], rowCount: row ? 1 : 0 };
      }

      // UPDATE sessions SET revoked_at ... WHERE user_id = $1 AND id != $2 (revokeOthers)
      if (/UPDATE sessions\s+SET revoked_at = now\(\)\s+WHERE user_id\s+=\s+\$1::uuid\s+AND id\s+!=\s+\$2::uuid/i.test(s)) {
        const [userId, excludeId] = params as [string, string];
        const now = new Date();
        let count = 0;
        for (const r of sessionStore) {
          if (r.user_id === userId && r.id !== excludeId && r.revoked_at === null && r.expires_at > now) {
            r.revoked_at = new Date();
            count++;
          }
        }
        return { rows: [], rowCount: count };
      }

      // UPDATE sessions SET revoked_at ... WHERE user_id = $1 (revokeAll)
      if (/UPDATE sessions\s+SET revoked_at = now\(\)\s+WHERE user_id\s+=\s+\$1::uuid\s+AND revoked_at IS NULL/i.test(s)) {
        const [userId] = params as [string];
        const now = new Date();
        let count = 0;
        for (const r of sessionStore) {
          if (r.user_id === userId && r.revoked_at === null && r.expires_at > now) {
            r.revoked_at = new Date();
            count++;
          }
        }
        return { rows: [], rowCount: count };
      }

      // UPDATE sessions SET last_active (touch)
      if (/UPDATE sessions SET last_active/i.test(s)) {
        const [sessionId] = params as [string];
        const row = sessionStore.find(r => r.id === sessionId && r.revoked_at === null);
        if (row) row.last_active = new Date();
        return { rows: [], rowCount: row ? 1 : 0 };
      }

      // DELETE FROM sessions (cleanup)
      if (/DELETE FROM sessions/i.test(s)) {
        const cutoff = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
        const before = sessionStore.length;
        sessionStore = sessionStore.filter(r =>
          !(r.expires_at < cutoff && r.revoked_at !== null),
        );
        return { rows: [], rowCount: before - sessionStore.length };
      }

      return { rows: [], rowCount: 0 };
    },
  } as unknown as DatabaseClient;
}

const USER_A = 'aaaaaaaa-0000-0000-0000-000000000001' as UserId;
const USER_B = 'bbbbbbbb-0000-0000-0000-000000000002' as UserId;

// ---------------------------------------------------------------------------
// sm-01 — Raw token stored as SHA-256 hash only
// ---------------------------------------------------------------------------

describe('sm-01: raw session token is never stored; only SHA-256 hash is persisted', () => {
  beforeEach(() => { sessionStore = []; });

  it('stored token_hash is 64 hex chars (SHA-256), not the raw base64url token', async () => {
    const db   = makeFakeDb();
    const repo = new SessionsRepository(db);
    const rawToken = await repo.createSession(USER_A, db);

    // Raw token is 32 bytes → base64url: ~43 chars
    expect(rawToken.length).toBeGreaterThanOrEqual(40);

    const stored = sessionStore[0]!;
    expect(stored.token_hash).not.toBe(rawToken);
    expect(stored.token_hash).toHaveLength(64);
    expect(/^[0-9a-f]{64}$/.test(stored.token_hash)).toBe(true);
  });

  it('SHA-256 of raw token matches the stored hash', async () => {
    const db   = makeFakeDb();
    const repo = new SessionsRepository(db);
    const rawToken = await repo.createSession(USER_A, db);

    const expectedHash = crypto.createHash('sha256').update(rawToken).digest('hex');
    expect(sessionStore[0]!.token_hash).toBe(expectedHash);
  });

  it('findActiveByTokenHash finds session by raw token hash lookup', async () => {
    const db   = makeFakeDb();
    const repo = new SessionsRepository(db);
    const rawToken = await repo.createSession(USER_A, db);
    const hash     = SessionsRepository.hashToken(rawToken);

    const found = await repo.findActiveByTokenHash(hash, db);
    expect(found).not.toBeNull();
    expect(found!.user_id).toBe(USER_A);
  });
});

// ---------------------------------------------------------------------------
// sm-02 — Revoking session A from session B
// ---------------------------------------------------------------------------

describe('sm-02: revoke session A from session B — session A becomes UNAUTHENTICATED', () => {
  beforeEach(() => { sessionStore = []; });

  it('revoked session is no longer returned by findActiveByTokenHash', async () => {
    const db   = makeFakeDb();
    const repo = new SessionsRepository(db);

    const tokenA = await repo.createSession(USER_A, db);
    const tokenB = await repo.createSession(USER_A, db);

    const sessionA = sessionStore.find(r => r.token_hash === SessionsRepository.hashToken(tokenA))!;

    // Revoke A using session B's context (both belong to USER_A)
    const revoked = await repo.revoke(sessionA.id, USER_A, db);
    expect(revoked).toBe(true);

    // Session A is no longer active
    const found = await repo.findActiveByTokenHash(SessionsRepository.hashToken(tokenA), db);
    expect(found).toBeNull();

    // Session B is still active
    const foundB = await repo.findActiveByTokenHash(SessionsRepository.hashToken(tokenB), db);
    expect(foundB).not.toBeNull();
  });

  it('user B cannot revoke user A session (ownership scoping)', async () => {
    const db   = makeFakeDb();
    const repo = new SessionsRepository(db);

    const tokenA = await repo.createSession(USER_A, db);
    const sessionA = sessionStore.find(r => r.token_hash === SessionsRepository.hashToken(tokenA))!;

    // USER_B attempts to revoke USER_A's session
    const revoked = await repo.revoke(sessionA.id, USER_B, db);
    expect(revoked).toBe(false);

    // Session A is still active
    const found = await repo.findActiveByTokenHash(SessionsRepository.hashToken(tokenA), db);
    expect(found).not.toBeNull();
  });
});

// ---------------------------------------------------------------------------
// sm-03 — Password change invalidates all sessions
// ---------------------------------------------------------------------------

describe('sm-03: revokeAllForUser invalidates every session', () => {
  beforeEach(() => { sessionStore = []; });

  it('all sessions for user are revoked; none appear in findAllActiveForUser', async () => {
    const db   = makeFakeDb();
    const repo = new SessionsRepository(db);

    // Create 3 sessions for USER_A
    await repo.createSession(USER_A, db);
    await repo.createSession(USER_A, db);
    await repo.createSession(USER_A, db);

    expect((await repo.findAllActiveForUser(USER_A, db)).length).toBe(3);

    const count = await repo.revokeAllForUser(USER_A, db);
    expect(count).toBe(3);

    expect((await repo.findAllActiveForUser(USER_A, db)).length).toBe(0);
  });

  it('revokeAllForUser does not touch sessions belonging to other users', async () => {
    const db   = makeFakeDb();
    const repo = new SessionsRepository(db);

    await repo.createSession(USER_A, db);
    await repo.createSession(USER_B, db);

    await repo.revokeAllForUser(USER_A, db);

    expect((await repo.findAllActiveForUser(USER_B, db)).length).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// sm-04 — Idle session past 7-day window
// ---------------------------------------------------------------------------

describe('sm-04: idle-expired session is not returned by findActiveByTokenHash', () => {
  beforeEach(() => { sessionStore = []; });

  it('session with expires_at in the past is not returned (simulates 7-day idle expiry)', async () => {
    const db   = makeFakeDb();
    const repo = new SessionsRepository(db);

    const rawToken = await repo.createSession(USER_A, db);

    // Manually backdate expires_at to simulate idle expiry
    const row = sessionStore[0]!;
    row.expires_at = new Date(Date.now() - 1); // expired 1ms ago

    const found = await repo.findActiveByTokenHash(SessionsRepository.hashToken(rawToken), db);
    expect(found).toBeNull();
  });

  it('non-expired session with recent last_active is still returned', async () => {
    const db   = makeFakeDb();
    const repo = new SessionsRepository(db);

    const rawToken = await repo.createSession(USER_A, db);

    const found = await repo.findActiveByTokenHash(SessionsRepository.hashToken(rawToken), db);
    expect(found).not.toBeNull();
  });
});

// ---------------------------------------------------------------------------
// sm-05 — remember_me session absolute expiry at 30 days
// ---------------------------------------------------------------------------

describe('sm-05: remember_me=true session stores 30-day expiry', () => {
  beforeEach(() => { sessionStore = []; });

  it('default session expires in 7 days', async () => {
    const db   = makeFakeDb();
    const repo = new SessionsRepository(db);

    await repo.createSession(USER_A, db, { rememberMe: false });

    const row = sessionStore[0]!;
    const diffMs = row.expires_at.getTime() - row.created_at.getTime();
    const days   = diffMs / (24 * 60 * 60 * 1000);
    expect(days).toBeCloseTo(7, 0);
    expect(row.remember_me).toBe(false);
  });

  it('remember_me session expires in 30 days', async () => {
    const db   = makeFakeDb();
    const repo = new SessionsRepository(db);

    await repo.createSession(USER_A, db, { rememberMe: true });

    const row = sessionStore[0]!;
    const diffMs = row.expires_at.getTime() - row.created_at.getTime();
    const days   = diffMs / (24 * 60 * 60 * 1000);
    expect(days).toBeCloseTo(30, 0);
    expect(row.remember_me).toBe(true);
  });

  it('remember_me session past 30-day mark is not returned', async () => {
    const db   = makeFakeDb();
    const repo = new SessionsRepository(db);

    const rawToken = await repo.createSession(USER_A, db, { rememberMe: true });

    // Backdate expires_at past 30 days
    const row = sessionStore[0]!;
    row.expires_at = new Date(Date.now() - 1);

    const found = await repo.findActiveByTokenHash(SessionsRepository.hashToken(rawToken), db);
    expect(found).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// sm-06 — Concurrent revocations are idempotent
// ---------------------------------------------------------------------------

describe('sm-06: concurrent revocations on the same session are idempotent', () => {
  beforeEach(() => { sessionStore = []; });

  it('revoking the same session twice returns false on the second call', async () => {
    const db   = makeFakeDb();
    const repo = new SessionsRepository(db);

    const rawToken = await repo.createSession(USER_A, db);
    const sessionId = sessionStore[0]!.id;

    const first  = await repo.revoke(sessionId, USER_A, db);
    const second = await repo.revoke(sessionId, USER_A, db);

    expect(first).toBe(true);
    expect(second).toBe(false);  // already revoked — WHERE revoked_at IS NULL matched 0 rows
  });

  it('revokeAllForUser called twice does not double-revoke or throw', async () => {
    const db   = makeFakeDb();
    const repo = new SessionsRepository(db);

    await repo.createSession(USER_A, db);
    await repo.createSession(USER_A, db);

    const first  = await repo.revokeAllForUser(USER_A, db);
    const second = await repo.revokeAllForUser(USER_A, db);

    expect(first).toBe(2);
    expect(second).toBe(0);  // nothing left to revoke
  });

  it('revokeOthersForUser called twice is also idempotent', async () => {
    const db   = makeFakeDb();
    const repo = new SessionsRepository(db);

    const current = await repo.createSession(USER_A, db);
    await repo.createSession(USER_A, db);
    await repo.createSession(USER_A, db);

    const currentId = sessionStore.find(
      r => r.token_hash === SessionsRepository.hashToken(current),
    )!.id;

    const first  = await repo.revokeOthersForUser(USER_A, currentId, db);
    const second = await repo.revokeOthersForUser(USER_A, currentId, db);

    expect(first).toBe(2);
    expect(second).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// Utility function coverage
// ---------------------------------------------------------------------------

describe('parsePlatform', () => {
  it('returns ios for iPhone UA', () => {
    expect(parsePlatform('Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X)')).toBe('ios');
  });
  it('returns android for Android UA', () => {
    expect(parsePlatform('Dalvik/2.1.0 (Linux; Android 14; Pixel 8)')).toBe('android');
  });
  it('returns web for Chrome UA', () => {
    expect(parsePlatform('Mozilla/5.0 (Macintosh) AppleWebKit/537.36 Chrome/126.0')).toBe('web');
  });
  it('returns api for curl-like UA', () => {
    expect(parsePlatform('axios/1.7.2')).toBe('api');
  });
  it('returns unknown for null', () => {
    expect(parsePlatform(null)).toBe('unknown');
  });
});

describe('maskIp', () => {
  it('masks last two octets of IPv4', () => {
    expect(maskIp('192.168.10.55')).toBe('192.168.*.*');
  });
  it('returns null for null input', () => {
    expect(maskIp(null)).toBeNull();
  });
  it('does not crash on unusual input', () => {
    expect(() => maskIp('not-an-ip')).not.toThrow();
  });
});
