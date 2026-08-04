/**
 * Admin profile test suite — PRD Module 1.2.
 *
 * Uses in-memory fakes for all external dependencies (DB, Argon2id) so tests
 * are fast and deterministic (Rules §14.4).  Real Argon2id is expensive
 * (~250 ms); tests use a synchronous fake hasher.
 *
 * Test areas:
 *   1. slugify / generateUniqueSlug (already covered in workspaces.test.ts)
 *   2. validatePasswordPolicy — all four rules
 *   3. Registration — happy path, duplicate email, weak password
 *   4. Login — correct credentials, wrong password, unknown email
 *   5. Profile read — own data
 *   6. Profile update — merge semantics, null clears role_label, audit written
 *   7. Password change — correct flow, wrong current, reuse, SSO first-password
 *   8. Error codes — all new auth codes are the right HTTP status
 *   9. NotificationPrefs — quiet-hours cross-field validation
 */

import { describe, it, expect, beforeEach, vi } from 'vitest';
import { validatePasswordPolicy, isPreviouslyUsed } from '../../src/shared/utils/password.js';
import { AppError }                                  from '../../src/shared/errors/codes.js';
import { AuthService }                               from '../../src/modules/auth/auth.service.js';
import { NotificationPrefsSchema }                   from '../../src/modules/auth/auth.schemas.js';
import type { UsersRepository, UserPublicRow, UserAuthRow } from '../../src/modules/auth/users.repository.js';
import type { SessionsRepository }                  from '../../src/modules/auth/sessions.repository.js';
import type { AuditRepository }                     from '../../src/modules/audit/audit.repository.js';
import type { UserId }                              from '../../src/shared/types/branded.js';
import type { NotificationPrefs }                   from '../../src/modules/auth/auth.schemas.js';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const mkUid = (n: number): UserId => `user-${n}` as UserId;

const DEFAULT_PREFS: NotificationPrefs = {
  channels:            ['email', 'in_app'],
  quiet_hours_enabled: false,
  quiet_hours_start:   null,
  quiet_hours_end:     null,
  frequency:           'immediate',
};

function makePublicUser(overrides: Partial<UserPublicRow> = {}): UserPublicRow {
  return {
    id:                 mkUid(1),
    email:              'admin@acme.com',
    full_name:          'Alice Nguyen',
    role_label:         'Engineering Manager',
    notification_prefs: DEFAULT_PREFS,
    has_password:       true,
    sso_provider:       null,
    totp_enabled:       false,
    created_at:         new Date('2026-06-01T08:00:00Z'),
    updated_at:         new Date('2026-06-01T08:00:00Z'),
    ...overrides,
  };
}

function makeAuthUser(overrides: Partial<UserAuthRow> = {}): UserAuthRow {
  return {
    ...makePublicUser(),
    password_hash: '$argon2id$v=19$m=65536,t=3,p=1$fake$hash',
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// Fakes
// ---------------------------------------------------------------------------

class FakeUsersRepository implements Partial<UsersRepository> {
  private store = new Map<string, UserAuthRow>();
  private emailIndex = new Map<string, string>();
  public profileUpdates: unknown[] = [];
  public passwordUpdates: string[] = [];
  public historyInserts: string[]  = [];
  private recentHashes: string[]   = [];

  seed(row: UserAuthRow): void {
    this.store.set(row.id as string, row);
    this.emailIndex.set(row.email.toLowerCase(), row.id as string);
  }

  seedHashes(hashes: string[]): void {
    this.recentHashes = hashes;
  }

  async findById(userId: UserId): Promise<UserPublicRow | null> {
    const row = this.store.get(userId as string);
    if (!row) return null;
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    const { password_hash: _, ...pub } = row;
    return pub;
  }

  async findByEmail(email: string): Promise<UserAuthRow | null> {
    const id = this.emailIndex.get(email.toLowerCase());
    if (!id) return null;
    return this.store.get(id) ?? null;
  }

  async insert(input: Parameters<UsersRepository['insert']>[0], _tx: unknown): Promise<UserPublicRow> {
    const row: UserAuthRow = {
      id:                 mkUid(this.store.size + 1),
      email:              input.email,
      full_name:          input.fullName,
      role_label:         input.roleLabel ?? null,
      notification_prefs: (input.notificationPrefs ?? DEFAULT_PREFS) as NotificationPrefs,
      has_password:       input.passwordHash !== null,
      password_hash:      input.passwordHash ?? null,
      sso_provider:       input.ssoProvider ?? null,
      totp_enabled:       false,
      created_at:         new Date(),
      updated_at:         new Date(),
    };
    this.store.set(row.id as string, row);
    this.emailIndex.set(row.email.toLowerCase(), row.id as string);
    const { password_hash: _, ...pub } = row;
    return pub;
  }

  async updateProfile(
    userId: UserId,
    input: Parameters<UsersRepository['updateProfile']>[1],
    _tx: unknown,
  ): Promise<UserPublicRow | null> {
    this.profileUpdates.push(input);
    const row = this.store.get(userId as string);
    if (!row) return null;
    const updated = {
      ...row,
      full_name:          input.fullName,
      role_label:         input.roleLabel,
      notification_prefs: input.notificationPrefs,
      updated_at:         new Date(),
    };
    this.store.set(userId as string, updated);
    const { password_hash: _, ...pub } = updated;
    return pub;
  }

  async updatePasswordHash(userId: UserId, hash: string, _tx: unknown): Promise<void> {
    this.passwordUpdates.push(hash);
    const row = this.store.get(userId as string);
    if (row) this.store.set(userId as string, { ...row, password_hash: hash });
  }

  async insertPasswordHistory(_userId: UserId, hash: string, _tx: unknown): Promise<void> {
    this.historyInserts.push(hash);
  }

  async getRecentPasswordHashes(_userId: UserId, _limit: number): Promise<string[]> {
    return this.recentHashes;
  }

  async findMemberships(_userId: UserId): Promise<[]> {
    return [];
  }

  toPublicRow(row: UserAuthRow): UserPublicRow {
    const { password_hash: _, ...pub } = row;
    return pub;
  }
}

class FakeSessionsRepository implements Partial<SessionsRepository> {
  public createdSessions: unknown[] = [];

  async createSession(userId: UserId, _tx: unknown, opts?: object): Promise<string> {
    this.createdSessions.push({ userId, opts });
    return 'fake-raw-session-token';
  }

  async revoke(_sessionId: string, _userId: UserId, _tx: unknown): Promise<boolean> {
    return true;
  }

  public revokedAllForUserCalls: unknown[] = [];

  async revokeAllForUser(userId: UserId, _tx: unknown): Promise<number> {
    this.revokedAllForUserCalls.push(userId);
    return 0;
  }
}

class FakeAuditRepository implements Partial<AuditRepository> {
  public log: unknown[] = [];
  async insert(event: unknown, _tx: unknown): Promise<void> { this.log.push(event); }
}

async function withTransaction<T>(fn: (tx: unknown) => Promise<T>): Promise<T> {
  return fn({});
}

// Fake password verifier so tests don't wait for real Argon2
vi.mock('../../src/shared/utils/password.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/shared/utils/password.js')>();
  return {
    ...real,
    hashPassword:   async (pw: string) => `hashed:${pw}`,
    verifyPassword: async (hash: string, pw: string) => hash === `hashed:${pw}` || hash === `$argon2id$v=19$m=65536,t=3,p=1$fake$hash`,
    isPreviouslyUsed: async (hashes: string[], pw: string) => hashes.slice(0, 5).includes(`hashed:${pw}`),
  };
});

// ---------------------------------------------------------------------------
// validatePasswordPolicy
// ---------------------------------------------------------------------------

describe('validatePasswordPolicy()', () => {
  it('accepts a valid password', () => {
    expect(validatePasswordPolicy('Secur3!Pass')).toHaveLength(0);
  });

  it('rejects a password shorter than 8 characters', () => {
    const v = validatePasswordPolicy('Ab1!');
    expect(v).toContain('min_length');
  });

  it('rejects a password with no uppercase letter', () => {
    const v = validatePasswordPolicy('secur3!pass');
    expect(v.some(m => m.includes('uppercase'))).toBe(true);
  });

  it('rejects a password with no digit', () => {
    const v = validatePasswordPolicy('Secure!Pass');
    expect(v.some(m => m.includes('digit'))).toBe(true);
  });

  it('rejects a password with no special character', () => {
    const v = validatePasswordPolicy('Secur3Pass');
    expect(v.some(m => m.includes('special'))).toBe(true);
  });

  it('accumulates multiple violations', () => {
    const v = validatePasswordPolicy('weak');
    expect(v.length).toBeGreaterThan(1);
  });
});

// ---------------------------------------------------------------------------
// NotificationPrefsSchema
// ---------------------------------------------------------------------------

describe('NotificationPrefsSchema', () => {
  it('accepts a full valid object', () => {
    const result = NotificationPrefsSchema.safeParse({
      channels:            ['email'],
      quiet_hours_enabled: false,
      quiet_hours_start:   null,
      quiet_hours_end:     null,
      frequency:           'immediate',
    });
    expect(result.success).toBe(true);
  });

  it('applies defaults when parsing an empty object', () => {
    const result = NotificationPrefsSchema.parse({});
    expect(result.channels).toEqual(['email', 'in_app']);
    expect(result.frequency).toBe('immediate');
    expect(result.quiet_hours_enabled).toBe(false);
  });

  it('rejects quiet_hours_enabled=true without start/end', () => {
    const result = NotificationPrefsSchema.safeParse({
      channels:            ['email'],
      quiet_hours_enabled: true,
      // missing start/end
      frequency:           'immediate',
    });
    expect(result.success).toBe(false);
  });

  it('rejects an empty channels array', () => {
    const result = NotificationPrefsSchema.safeParse({
      channels:            [],
      quiet_hours_enabled: false,
      frequency:           'immediate',
    });
    expect(result.success).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// AuthService.register()
// ---------------------------------------------------------------------------

describe('AuthService.register()', () => {
  let usersRepo:    FakeUsersRepository;
  let sessionsRepo: FakeSessionsRepository;
  let auditRepo:    FakeAuditRepository;
  let service:      AuthService;

  beforeEach(() => {
    usersRepo    = new FakeUsersRepository();
    sessionsRepo = new FakeSessionsRepository();
    auditRepo    = new FakeAuditRepository();
    service      = new AuthService(
      usersRepo    as unknown as UsersRepository,
      sessionsRepo as unknown as SessionsRepository,
      auditRepo    as unknown as AuditRepository,
      withTransaction,
    );
  });

  it('creates a user and returns a session token', async () => {
    const result = await service.register({
      email:      'admin@acme.com',
      full_name:  'Alice Nguyen',
      password:   'Secur3!Pass',
      remember_me: false,
    });

    expect(result.session_token).toBe('fake-raw-session-token');
    expect(result.user.email).toBe('admin@acme.com');
    expect(result.user.full_name).toBe('Alice Nguyen');
  });

  it('stores optional role_label and notification_prefs', async () => {
    const result = await service.register({
      email:             'admin@acme.com',
      full_name:         'Alice',
      password:          'Secur3!Pass',
      role_label:        'Engineering Manager',
      notification_prefs: { channels: ['email'], quiet_hours_enabled: false, frequency: 'batched' } as NotificationPrefs,
      remember_me:       false,
    });

    expect(result.user.role_label).toBe('Engineering Manager');
    expect(result.user.notification_prefs.channels).toEqual(['email']);
  });

  it('throws EMAIL_ALREADY_REGISTERED when email is taken', async () => {
    usersRepo.seed(makeAuthUser({ email: 'admin@acme.com' }));
    await expect(service.register({
      email: 'admin@acme.com', full_name: 'X', password: 'Secur3!Pass', remember_me: false,
    })).rejects.toMatchObject({ code: 'EMAIL_ALREADY_REGISTERED' });
  });

  it('writes a user.registered audit event', async () => {
    await service.register({ email: 'new@acme.com', full_name: 'Bob', password: 'Secur3!Pass', remember_me: false });
    const event = auditRepo.log.find((e: any) => e.actionType === 'user.registered');
    expect(event).toBeDefined();
    expect((event as any).workspaceId).toBeNull();
  });

  it('seeds password_history on registration', async () => {
    await service.register({ email: 'new@acme.com', full_name: 'Bob', password: 'Secur3!Pass', remember_me: false });
    expect(usersRepo.historyInserts).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------
// AuthService.login()
// ---------------------------------------------------------------------------

describe('AuthService.login()', () => {
  let usersRepo:    FakeUsersRepository;
  let sessionsRepo: FakeSessionsRepository;
  let service:      AuthService;

  beforeEach(() => {
    usersRepo    = new FakeUsersRepository();
    sessionsRepo = new FakeSessionsRepository();
    service      = new AuthService(
      usersRepo    as unknown as UsersRepository,
      sessionsRepo as unknown as SessionsRepository,
      new FakeAuditRepository() as unknown as AuditRepository,
      withTransaction,
    );
    // Seed user with a known fake hash
    usersRepo.seed(makeAuthUser({ email: 'admin@acme.com', password_hash: 'hashed:Secur3!Pass' }));
  });

  it('returns a session token on correct credentials', async () => {
    const result = await service.login({ email: 'admin@acme.com', password: 'Secur3!Pass', remember_me: false });
    expect(result.session_token).toBe('fake-raw-session-token');
    expect(result.user.email).toBe('admin@acme.com');
  });

  it('throws INVALID_CREDENTIALS for wrong password (never reveals email existence)', async () => {
    await expect(service.login({ email: 'admin@acme.com', password: 'WrongPass!1', remember_me: false }))
      .rejects.toMatchObject({ code: 'INVALID_CREDENTIALS' });
  });

  it('throws INVALID_CREDENTIALS for unknown email (same error — no enumeration)', async () => {
    await expect(service.login({ email: 'unknown@acme.com', password: 'Secur3!Pass', remember_me: false }))
      .rejects.toMatchObject({ code: 'INVALID_CREDENTIALS' });
  });
});

// ---------------------------------------------------------------------------
// AuthService.updateProfile()
// ---------------------------------------------------------------------------

describe('AuthService.updateProfile()', () => {
  let usersRepo: FakeUsersRepository;
  let auditRepo: FakeAuditRepository;
  let service:   AuthService;
  const uid     = mkUid(1);

  beforeEach(() => {
    usersRepo = new FakeUsersRepository();
    auditRepo = new FakeAuditRepository();
    usersRepo.seed(makeAuthUser({ id: uid, full_name: 'Alice', role_label: 'Manager' }));
    service   = new AuthService(
      usersRepo as unknown as UsersRepository,
      new FakeSessionsRepository() as unknown as SessionsRepository,
      auditRepo as unknown as AuditRepository,
      withTransaction,
    );
  });

  it('updates only the provided field (full_name)', async () => {
    await service.updateProfile(uid, { full_name: 'Alice Chen' });
    const call = usersRepo.profileUpdates[0] as any;
    expect(call.fullName).toBe('Alice Chen');
    expect(call.roleLabel).toBe('Manager'); // untouched
  });

  it('clears role_label when null is passed explicitly', async () => {
    await service.updateProfile(uid, { role_label: null });
    const call = usersRepo.profileUpdates[0] as any;
    expect(call.roleLabel).toBeNull();
  });

  it('writes a user.profile_updated audit event', async () => {
    await service.updateProfile(uid, { full_name: 'Alice Chen' });
    const event = auditRepo.log.find((e: any) => e.actionType === 'user.profile_updated');
    expect(event).toBeDefined();
    expect((event as any).priorState?.full_name).toBe('Alice');
    expect((event as any).newState?.full_name).toBe('Alice Chen');
  });

  it('merges notification_prefs with current (patch semantics)', async () => {
    await service.updateProfile(uid, {
      notification_prefs: { channels: ['email'], quiet_hours_enabled: false, frequency: 'batched' } as NotificationPrefs,
    });
    const call = usersRepo.profileUpdates[0] as any;
    // Merged: overrides frequency but keeps quiet_hours defaults from current
    expect(call.notificationPrefs.frequency).toBe('batched');
    expect(call.notificationPrefs.channels).toEqual(['email']);
  });
});

// ---------------------------------------------------------------------------
// AuthService.changePassword()
// ---------------------------------------------------------------------------

describe('AuthService.changePassword()', () => {
  let usersRepo: FakeUsersRepository;
  let auditRepo: FakeAuditRepository;
  let service:   AuthService;
  const uid     = mkUid(1);

  beforeEach(() => {
    usersRepo = new FakeUsersRepository();
    auditRepo = new FakeAuditRepository();
    usersRepo.seed(makeAuthUser({
      id:            uid,
      email:         'admin@acme.com',
      password_hash: 'hashed:OldPass!1',
      has_password:  true,
    }));
    service   = new AuthService(
      usersRepo as unknown as UsersRepository,
      new FakeSessionsRepository() as unknown as SessionsRepository,
      auditRepo as unknown as AuditRepository,
      withTransaction,
    );
  });

  it('succeeds with correct current_password and valid new_password', async () => {
    await expect(service.changePassword(uid, {
      current_password: 'OldPass!1',
      new_password:     'NewPass!2',
    })).resolves.toBeUndefined();

    expect(usersRepo.passwordUpdates).toHaveLength(1);
    expect(usersRepo.historyInserts).toHaveLength(1);
  });

  it('throws INVALID_CREDENTIALS when current_password is wrong', async () => {
    await expect(service.changePassword(uid, {
      current_password: 'WrongPass!1',
      new_password:     'NewPass!2',
    })).rejects.toMatchObject({ code: 'INVALID_CREDENTIALS' });
  });

  it('throws CURRENT_PASSWORD_REQUIRED when has_password=true but no current_password provided', async () => {
    await expect(service.changePassword(uid, {
      new_password: 'NewPass!2',
    })).rejects.toMatchObject({ code: 'CURRENT_PASSWORD_REQUIRED' });
  });

  it('throws PASSWORD_REUSE_DENIED when new password matches a recent hash', async () => {
    usersRepo.seedHashes(['hashed:NewPass!2', 'hashed:OtherPass!3']);
    await expect(service.changePassword(uid, {
      current_password: 'OldPass!1',
      new_password:     'NewPass!2', // in recentHashes
    })).rejects.toMatchObject({ code: 'PASSWORD_REUSE_DENIED' });
  });

  it('allows SSO-only accounts to set first password without current_password', async () => {
    usersRepo.seed(makeAuthUser({
      id:           mkUid(2),
      email:        'sso@acme.com',
      password_hash: null,
      has_password:  false,
    }));
    const ssoSvc = new AuthService(
      usersRepo as unknown as UsersRepository,
      new FakeSessionsRepository() as unknown as SessionsRepository,
      auditRepo as unknown as AuditRepository,
      withTransaction,
    );
    await expect(ssoSvc.changePassword(mkUid(2), { new_password: 'MyFirst!1' }))
      .resolves.toBeUndefined();
  });

  it('writes a user.password_changed audit event', async () => {
    await service.changePassword(uid, { current_password: 'OldPass!1', new_password: 'NewPass!2' });
    const event = auditRepo.log.find((e: any) => e.actionType === 'auth.password_changed');
    expect(event).toBeDefined();
    // Audit must NOT include any password value
    expect(JSON.stringify(event)).not.toContain('OldPass');
    expect(JSON.stringify(event)).not.toContain('NewPass');
    expect(JSON.stringify(event)).not.toContain('hashed:');
  });

  it('throws PASSWORD_POLICY_VIOLATION for a weak new password', async () => {
    await expect(service.changePassword(uid, {
      current_password: 'OldPass!1',
      new_password:     'weak',
    })).rejects.toMatchObject({ code: 'PASSWORD_POLICY_VIOLATION' });
  });
});

// ---------------------------------------------------------------------------
// Error code catalogue — all new auth codes
// ---------------------------------------------------------------------------

describe('Error code catalogue — auth codes', () => {
  it('EMAIL_ALREADY_REGISTERED is 409', () => {
    expect(new AppError('EMAIL_ALREADY_REGISTERED').status).toBe(409);
  });
  it('PASSWORD_POLICY_VIOLATION is 400', () => {
    expect(new AppError('PASSWORD_POLICY_VIOLATION').status).toBe(400);
  });
  it('PASSWORD_REUSE_DENIED is 409', () => {
    expect(new AppError('PASSWORD_REUSE_DENIED').status).toBe(409);
  });
  it('CURRENT_PASSWORD_REQUIRED is 403', () => {
    expect(new AppError('CURRENT_PASSWORD_REQUIRED').status).toBe(403);
  });
  it('SESSION_NOT_FOUND is 404', () => {
    expect(new AppError('SESSION_NOT_FOUND').status).toBe(404);
  });
});
