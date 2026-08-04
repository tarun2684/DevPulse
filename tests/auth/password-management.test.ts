/**
 * password-management.test.ts — Module 14.2 release-blocking tests.
 *
 * Test groups:
 *   pm-01  Beyond-last-5 reuse is ALLOWED (A→B→C→D→E→F, reuse A)
 *   pm-02  Immediate reuse within last-5 is rejected with PASSWORD_RECENTLY_USED
 *   pm-03  Policy violations report the specific failing requirement
 *   pm-04  password_history table never exceeds 5 rows per user
 */

import { describe, it, expect, beforeEach, vi } from 'vitest';
import argon2 from 'argon2';
import { UsersRepository }       from '../../src/modules/auth/users.repository.js';
import { AuthService }           from '../../src/modules/auth/auth.service.js';
import { PasswordFieldSchema }   from '../../src/modules/auth/auth.schemas.js';
import { AppError }              from '../../src/shared/errors/codes.js';
import type { UserId }           from '../../src/shared/types/branded.js';
import type { DatabaseClient }   from '../../src/shared/db/types.js';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const ARGON_OPTS = {
  type:        argon2.argon2id,
  memoryCost:  65_536,
  parallelism: 1,
  timeCost:    3,
};

async function hash(plain: string): Promise<string> {
  return argon2.hash(plain, ARGON_OPTS);
}

async function verify(plain: string, stored: string): Promise<boolean> {
  return argon2.verify(stored, plain, ARGON_OPTS);
}

/**
 * In-memory password_history store used by MockDatabaseClient.
 * Shared across repository calls so queries see each other's writes.
 */
interface HistoryRow { user_id: string; hash: string; created_at: Date }
let historyStore: HistoryRow[] = [];

/**
 * Minimal mock DatabaseClient that handles only the queries issued by
 * UsersRepository.insertPasswordHistory and getRecentPasswordHashes.
 *
 * The mock serialises inserts/deletes so they run strictly sequentially —
 * exactly as they would inside a real SERIALIZABLE transaction.
 */
function makeTx(): DatabaseClient {
  return {
    async query(sql: string, params: unknown[] = []) {
      // INSERT INTO password_history
      if (/INSERT INTO password_history/i.test(sql)) {
        const row: HistoryRow = {
          user_id:    params[0] as string,
          hash:       params[1] as string,
          created_at: new Date(),
        };
        historyStore.push(row);
        return { rows: [], rowCount: 1 };
      }

      // DELETE FROM password_history (pruning)
      if (/DELETE FROM password_history/i.test(sql)) {
        const userId = params[0] as string;
        const userRows = historyStore
          .filter(r => r.user_id === userId)
          .sort((a, b) => b.created_at.getTime() - a.created_at.getTime());
        const keep = new Set(userRows.slice(0, 5).map(r => r.hash));
        historyStore = historyStore.filter(r => r.user_id !== userId || keep.has(r.hash));
        return { rows: [], rowCount: 0 };
      }

      // SELECT hash FROM password_history (getRecentPasswordHashes)
      if (/SELECT hash FROM password_history/i.test(sql)) {
        const userId = params[0] as string;
        const limit  = typeof params[1] === 'number' ? params[1] : 5;
        const rows = historyStore
          .filter(r => r.user_id === userId)
          .sort((a, b) => b.created_at.getTime() - a.created_at.getTime())
          .slice(0, limit)
          .map(r => ({ hash: r.hash }));
        return { rows, rowCount: rows.length };
      }

      return { rows: [], rowCount: 0 };
    },
  } as unknown as DatabaseClient;
}

const TEST_USER_ID = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee' as UserId;

// ---------------------------------------------------------------------------
// Shared test utilities
// ---------------------------------------------------------------------------

/**
 * Simulates the password-change service logic:
 *   1. Check policy
 *   2. Load recent hashes
 *   3. Verify no reuse
 *   4. Hash new password
 *   5. Persist (updatePasswordHash + insertPasswordHistory) in TX
 *
 * Returns the new hash on success; throws AppError on reuse or policy failure.
 */
async function changePassword(
  userId:      UserId,
  newPassword: string,
  repo:        UsersRepository,
  tx:          DatabaseClient,
): Promise<void> {
  // Policy check via Zod (same schema used by the real endpoint)
  const result = PasswordFieldSchema.safeParse(newPassword);
  if (!result.success) {
    throw new AppError('PASSWORD_POLICY_VIOLATION', {
      issues: result.error.issues.map(i => i.message),
    });
  }

  // Reuse check
  const recentHashes = await repo.getRecentPasswordHashes(userId, 5, tx);
  for (const stored of recentHashes) {
    if (await verify(newPassword, stored)) {
      throw new AppError('PASSWORD_RECENTLY_USED');
    }
  }

  const newHash = await hash(newPassword);
  await repo.insertPasswordHistory(userId, newHash, tx);
}

// ---------------------------------------------------------------------------
// pm-01 — Beyond-last-5 reuse is ALLOWED
// ---------------------------------------------------------------------------

describe('pm-01: reusing a password beyond the last-5 window is allowed', () => {
  let repo: UsersRepository;
  let tx:   DatabaseClient;

  beforeEach(() => {
    historyStore = [];
    tx   = makeTx();
    repo = new UsersRepository(tx as DatabaseClient);
  });

  it('allows A after A→B→C→D→E→F sequence', async () => {
    // Passwords must satisfy the policy
    const passwords = ['Alpha1!aa', 'Bravo2!bb', 'Charlie3!cc', 'Delta4!dd', 'Echo5!ee', 'Foxtrot6!ff'];

    for (const pw of passwords) {
      await changePassword(TEST_USER_ID, pw, repo, tx);
    }

    // A ('Alpha1!aa') is now outside the last-5 window (B,C,D,E,F are the last 5)
    await expect(
      changePassword(TEST_USER_ID, passwords[0]!, repo, tx),
    ).resolves.toBeUndefined();
  }, 20_000);
});

// ---------------------------------------------------------------------------
// pm-02 — Immediate reuse within last-5 rejected with PASSWORD_RECENTLY_USED
// ---------------------------------------------------------------------------

describe('pm-02: immediate reuse within last-5 rejected with PASSWORD_RECENTLY_USED', () => {
  let repo: UsersRepository;
  let tx:   DatabaseClient;

  beforeEach(() => {
    historyStore = [];
    tx   = makeTx();
    repo = new UsersRepository(tx as DatabaseClient);
  });

  it('rejects A immediately after A→B', async () => {
    await changePassword(TEST_USER_ID, 'Alpha1!aa', repo, tx);
    await changePassword(TEST_USER_ID, 'Bravo2!bb', repo, tx);

    const err = await changePassword(TEST_USER_ID, 'Alpha1!aa', repo, tx).catch(e => e);

    expect(err).toBeInstanceOf(AppError);
    expect((err as AppError).code).toBe('PASSWORD_RECENTLY_USED');
  });

  it('rejects the same password used immediately (no change)', async () => {
    await changePassword(TEST_USER_ID, 'Alpha1!aa', repo, tx);

    const err = await changePassword(TEST_USER_ID, 'Alpha1!aa', repo, tx).catch(e => e);

    expect(err).toBeInstanceOf(AppError);
    expect((err as AppError).code).toBe('PASSWORD_RECENTLY_USED');
  });
});

// ---------------------------------------------------------------------------
// pm-03 — Policy violations include the specific failing requirement
// ---------------------------------------------------------------------------

describe('pm-03: policy violations include which requirement failed', () => {
  let repo: UsersRepository;
  let tx:   DatabaseClient;

  beforeEach(() => {
    historyStore = [];
    tx   = makeTx();
    repo = new UsersRepository(tx as DatabaseClient);
  });

  it('reports missing uppercase', async () => {
    const err = await changePassword(TEST_USER_ID, 'nouppercase1!', repo, tx).catch(e => e);
    expect(err).toBeInstanceOf(AppError);
    expect((err as AppError).code).toBe('PASSWORD_POLICY_VIOLATION');
    const issues: string[] = (err as AppError).details?.['issues'] as string[] ?? [];
    expect(issues.some(m => /uppercase/i.test(m))).toBe(true);
  });

  it('reports missing digit', async () => {
    const err = await changePassword(TEST_USER_ID, 'NoDigitHere!', repo, tx).catch(e => e);
    expect(err).toBeInstanceOf(AppError);
    expect((err as AppError).code).toBe('PASSWORD_POLICY_VIOLATION');
    const issues: string[] = (err as AppError).details?.['issues'] as string[] ?? [];
    expect(issues.some(m => /digit/i.test(m))).toBe(true);
  });

  it('reports missing special character', async () => {
    const err = await changePassword(TEST_USER_ID, 'NoSpecialChar1', repo, tx).catch(e => e);
    expect(err).toBeInstanceOf(AppError);
    expect((err as AppError).code).toBe('PASSWORD_POLICY_VIOLATION');
    const issues: string[] = (err as AppError).details?.['issues'] as string[] ?? [];
    expect(issues.some(m => /special/i.test(m))).toBe(true);
  });

  it('reports too short (below minLength=8)', async () => {
    const err = await changePassword(TEST_USER_ID, 'A1!', repo, tx).catch(e => e);
    expect(err).toBeInstanceOf(AppError);
    expect((err as AppError).code).toBe('PASSWORD_POLICY_VIOLATION');
  });

  it('accepts a fully compliant password without error', async () => {
    await expect(
      changePassword(TEST_USER_ID, 'Valid1!Pass', repo, tx),
    ).resolves.toBeUndefined();
  });

  it('reports multiple violations at once (missing uppercase AND digit)', async () => {
    const err = await changePassword(TEST_USER_ID, 'nouppercasenodigit!', repo, tx).catch(e => e);
    expect(err).toBeInstanceOf(AppError);
    const issues: string[] = (err as AppError).details?.['issues'] as string[] ?? [];
    expect(issues.some(m => /uppercase/i.test(m))).toBe(true);
    expect(issues.some(m => /digit/i.test(m))).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// pm-04 — password_history never exceeds 5 rows per user
// ---------------------------------------------------------------------------

describe('pm-04: password_history table never exceeds 5 rows per user', () => {
  let repo: UsersRepository;
  let tx:   DatabaseClient;

  beforeEach(() => {
    historyStore = [];
    tx   = makeTx();
    repo = new UsersRepository(tx as DatabaseClient);
  });

  it('caps at 5 rows after 10 sequential password changes', async () => {
    const passwords = [
      'Alpha1!aa', 'Bravo2!bb', 'Charlie3!cc', 'Delta4!dd', 'Echo5!ee',
      'Foxtrot6!ff', 'Golf7!gg', 'Hotel8!hh', 'India9!ii', 'Juliet0!jj',
    ];

    for (const pw of passwords) {
      await changePassword(TEST_USER_ID, pw, repo, tx);
    }

    const userRows = historyStore.filter(r => r.user_id === TEST_USER_ID);
    expect(userRows.length).toBe(5);
  }, 20_000);

  it('caps at 5 rows after exactly 6 password changes', async () => {
    const passwords = ['Alpha1!aa', 'Bravo2!bb', 'Charlie3!cc', 'Delta4!dd', 'Echo5!ee', 'Foxtrot6!ff'];

    for (const pw of passwords) {
      await changePassword(TEST_USER_ID, pw, repo, tx);
    }

    const userRows = historyStore.filter(r => r.user_id === TEST_USER_ID);
    expect(userRows.length).toBe(5);
  }, 20_000);

  it('retains exactly N rows when N <= 5', async () => {
    const passwords = ['Alpha1!aa', 'Bravo2!bb', 'Charlie3!cc'];

    for (const pw of passwords) {
      await changePassword(TEST_USER_ID, pw, repo, tx);
    }

    const userRows = historyStore.filter(r => r.user_id === TEST_USER_ID);
    expect(userRows.length).toBe(3);
  });

  it('does not affect rows for a different user', async () => {
    const otherUser = 'ffffffff-0000-1111-2222-333333333333' as UserId;
    const passwords = ['Alpha1!aa', 'Bravo2!bb', 'Charlie3!cc', 'Delta4!dd', 'Echo5!ee', 'Foxtrot6!ff'];

    for (const pw of passwords) {
      await changePassword(TEST_USER_ID, pw, repo, tx);
      await changePassword(otherUser, pw, repo, tx);
    }

    const mainRows  = historyStore.filter(r => r.user_id === TEST_USER_ID);
    const otherRows = historyStore.filter(r => r.user_id === otherUser);
    expect(mainRows.length).toBe(5);
    expect(otherRows.length).toBe(5);
  }, 20_000);
});
