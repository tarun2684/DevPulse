/**
 * Team member setup test suite — PRD Module 1.6.
 *
 * Uses in-memory fakes (Rules §14.4 — prefer fakes over mocks).
 *
 * Test areas:
 *   1. Seat limit enforcement in invitation creation
 *        — single invite within limit
 *        — single invite at limit → PLAN_LIMIT_DEVELOPERS
 *        — CSV batch: partial success (some rows fit, rest get per-row errors)
 *        — unlimited plan bypasses check
 *   2. Role change
 *        — happy path (developer → manager)
 *        — last-admin protection
 *        — no-op when role unchanged
 *        — audit event written
 *   3. Member removal
 *        — happy path
 *        — already-removed → MEMBER_ALREADY_REMOVED
 *        — last-admin protection
 *        — audit event written
 *   4. Git identity add
 *        — happy path GitHub + GitLab
 *        — duplicate handle in workspace → GIT_IDENTITY_CONFLICT
 *        — audit event written
 *   5. Git identity list and remove
 *        — list returns handles in order
 *        — remove happy path + audit event
 *        — remove not-found → GIT_IDENTITY_NOT_FOUND
 *   6. Error code HTTP statuses
 */

import { describe, it, expect, beforeEach } from 'vitest';
import { AppError }                          from '../../src/shared/errors/codes.js';
import { MembersService }                    from '../../src/modules/members/members.service.js';
import { InvitationsService }                from '../../src/modules/invitations/invitations.service.js';
import { StubPlanResolver }                  from '../../src/shared/billing/plan-limits.js';
import type { MembershipsRepository }        from '../../src/modules/memberships/memberships.repository.js';
import type { GitIdentitiesRepository, GitIdentityRow, GitIdentityId } from '../../src/modules/members/git-identities.repository.js';
import type { AuditRepository }              from '../../src/modules/audit/audit.repository.js';
import type { InvitationsRepository }        from '../../src/modules/invitations/invitations.repository.js';
import type { WorkspaceId, UserId, MembershipId } from '../../src/shared/types/branded.js';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const mkWsId   = (n: number) => `ws-${n}`    as WorkspaceId;
const mkUid    = (n: number) => `user-${n}`  as UserId;
const mkMemId  = (n: number) => `mem-${n}`   as MembershipId;
const mkGitId  = (n: number) => `git-${n}`   as GitIdentityId;

type MemberRow = { id: MembershipId; workspace_id: WorkspaceId; user_id: string; role: 'admin' | 'manager' | 'developer'; status: string };

function makeMember(overrides: Partial<MemberRow> = {}): MemberRow {
  return { id: mkMemId(1), workspace_id: mkWsId(1), user_id: mkUid(1), role: 'developer', status: 'active', ...overrides };
}

function makeGitRow(overrides: Partial<GitIdentityRow> = {}): GitIdentityRow {
  return {
    id:               mkGitId(1),
    workspace_id:     mkWsId(1),
    membership_id:    mkMemId(1),
    platform:         'github',
    handle:           'alice',
    external_user_id: null,
    created_at:       new Date(),
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// Fakes
// ---------------------------------------------------------------------------

class FakeMembershipsRepository implements Partial<MembershipsRepository> {
  private store = new Map<string, MemberRow>();
  private adminCount = 1;
  private committedSeats = 0;
  public roleUpdates: Array<{ id: MembershipId; role: string }> = [];
  public removals:    MembershipId[] = [];

  seed(row: MemberRow): void { this.store.set(row.id as string, row); }
  setAdminCount(n: number): void { this.adminCount = n; }
  setCommittedSeats(n: number): void { this.committedSeats = n; }

  async findById(id: MembershipId): Promise<MemberRow | null> {
    return this.store.get(id as string) ?? null;
  }
  async countAdmins(): Promise<number> { return this.adminCount; }
  async countCommittedSeats(): Promise<number> { return this.committedSeats; }

  // Simulate inline UPDATE calls used by MembersService
  async query(sql: string, params: unknown[]): Promise<{ rows: unknown[] }> {
    if (sql.includes('SET role')) {
      const id = params[0] as MembershipId;
      const newRole = params[2] as MemberRow['role'];
      this.roleUpdates.push({ id, role: newRole });
      const row = this.store.get(id as string);
      if (!row) return { rows: [] };
      const updated = { ...row, role: newRole, updated_at: new Date() };
      this.store.set(id as string, updated);
      return { rows: [updated] };
    }
    if (sql.includes("SET status = 'removed'")) {
      const id = params[0] as MembershipId;
      this.removals.push(id);
      const row = this.store.get(id as string);
      if (!row || row.status !== 'active') return { rows: [] };
      const updated = { ...row, status: 'removed', updated_at: new Date() };
      this.store.set(id as string, updated);
      return { rows: [updated] };
    }
    return { rows: [] };
  }
}

class FakeGitIdentitiesRepository implements Partial<GitIdentitiesRepository> {
  private store = new Map<string, GitIdentityRow>();
  private handles = new Map<string, string>(); // key → git identity id
  public inserts: GitIdentityRow[] = [];
  public deletes: GitIdentityId[]  = [];

  seed(row: GitIdentityRow): void {
    this.store.set(row.id as string, row);
    this.handles.set(`${row.workspace_id}:${row.platform}:${row.handle.toLowerCase()}`, row.id as string);
  }

  async insert(input: Parameters<GitIdentitiesRepository['insert']>[0], _tx: unknown): Promise<GitIdentityRow> {
    const key = `${input.workspaceId}:${input.platform}:${input.handle.toLowerCase()}`;
    if (this.handles.has(key)) {
      const err: unknown = new Error('unique violation'); (err as { code: string }).code = '23505'; throw err;
    }
    const row: GitIdentityRow = {
      id: mkGitId(this.inserts.length + 1),
      workspace_id:     input.workspaceId,
      membership_id:    input.membershipId,
      platform:         input.platform,
      handle:           input.handle,
      external_user_id: input.externalUserId,
      created_at:       new Date(),
    };
    this.store.set(row.id as string, row);
    this.handles.set(key, row.id as string);
    this.inserts.push(row);
    return row;
  }

  async findById(id: GitIdentityId): Promise<GitIdentityRow | null> {
    return this.store.get(id as string) ?? null;
  }

  async listForMembership(membershipId: MembershipId): Promise<GitIdentityRow[]> {
    return Array.from(this.store.values())
      .filter(r => r.membership_id === membershipId)
      .sort((a, b) => a.platform.localeCompare(b.platform) || a.handle.localeCompare(b.handle));
  }

  async delete(id: GitIdentityId, _wsId: WorkspaceId, _tx: unknown): Promise<GitIdentityRow | null> {
    const row = this.store.get(id as string);
    if (!row) return null;
    this.store.delete(id as string);
    this.deletes.push(id);
    return row;
  }
}

class FakeAuditRepository implements Partial<AuditRepository> {
  public log: unknown[] = [];
  async insert(event: unknown, _tx: unknown): Promise<void> { this.log.push(event); }
}

class FakeInvitationsRepository implements Partial<InvitationsRepository> {
  async insert(_input: unknown, _tx: unknown) {
    return { id: 'inv-1' as unknown, workspace_id: mkWsId(1), email: 'test@test.com', role: 'developer', token_hash: 'hash', expires_at: new Date(Date.now() + 72 * 3600 * 1000), accepted_at: null, revoked_at: null, resent_at: null, resent_count: 0, created_by: mkUid(1), created_at: new Date() } as any;
  }
}

async function withTransaction<T>(fn: (tx: any) => Promise<T>): Promise<T> { return fn({}); }

function makeInvitationsService(
  membershipsRepo: FakeMembershipsRepository,
  plan: ConstructorParameters<typeof StubPlanResolver>[0] = 'growth',
): InvitationsService {
  return new InvitationsService(
    new FakeInvitationsRepository() as any,
    membershipsRepo as any,
    { createOnAcceptance: async () => ({} as any) } as any,
    new FakeAuditRepository() as any,
    { findByEmail: async () => null, createFromInvitation: async (_i: any, _tx: any) => ({ id: mkUid(99) } as any), toPublicRow: (r: any) => r } as any,
    { createSession: async () => 'tok' } as any,
    withTransaction,
    { enqueue: async () => {} },
    new StubPlanResolver(plan),
  );
}

function makeMembersService(
  membershipsRepo: FakeMembershipsRepository,
  gitRepo: FakeGitIdentitiesRepository,
  auditRepo: FakeAuditRepository = new FakeAuditRepository(),
): MembersService {
  // MembersService runs raw `tx.query(...)` UPDATE statements inside its
  // transaction callback (see members.service.ts changeRole/removeMember).
  // FakeMembershipsRepository exposes a matching `query()` simulator, so the
  // fake transaction must hand that repo back as `tx`, not an empty object.
  const membersWithTransaction = async <T>(fn: (tx: any) => Promise<T>): Promise<T> =>
    fn(membershipsRepo);

  return new MembersService(
    membershipsRepo as unknown as MembershipsRepository,
    gitRepo        as unknown as GitIdentitiesRepository,
    auditRepo      as unknown as AuditRepository,
    membersWithTransaction,
  );
}

// ---------------------------------------------------------------------------
// Seat limit enforcement in invitation creation
// ---------------------------------------------------------------------------

describe('InvitationsService seat limit enforcement', () => {
  it('creates invitation on unlimited (growth) plan without seat check', async () => {
    const membRepo = new FakeMembershipsRepository();
    membRepo.setCommittedSeats(15);
    const svc  = makeInvitationsService(membRepo, 'growth');
    const resp = await svc.create(mkWsId(1), mkUid(1), { email: 'x@x.com', role: 'developer' });
    expect(resp.results[0]?.ok).toBe(true);
  });

  it('blocks invite when free plan is at limit (3 seats)', async () => {
    const membRepo = new FakeMembershipsRepository();
    membRepo.setCommittedSeats(3); // at the free limit
    const svc  = makeInvitationsService(membRepo, 'free');
    const resp = await svc.create(mkWsId(1), mkUid(1), { email: 'x@x.com', role: 'developer' });
    expect(resp.results[0]?.ok).toBe(false);
    expect((resp.results[0] as any).code).toBe('PLAN_LIMIT_DEVELOPERS');
  });

  it('CSV batch: first N rows succeed, remaining rows get per-row PLAN_LIMIT_DEVELOPERS', async () => {
    const membRepo = new FakeMembershipsRepository();
    membRepo.setCommittedSeats(2); // free plan has 3 seats, 1 available
    const svc = makeInvitationsService(membRepo, 'free');

    const resp = await svc.create(mkWsId(1), mkUid(1), [
      { email: 'a@a.com', role: 'developer' }, // seat 3 — fits
      { email: 'b@b.com', role: 'developer' }, // seat 4 — exceeds
      { email: 'c@c.com', role: 'developer' }, // seat 5 — exceeds
    ]);

    expect(resp.results).toHaveLength(3);
    expect(resp.results[0]?.ok).toBe(true);
    expect(resp.results[1]?.ok).toBe(false);
    expect((resp.results[1] as any).code).toBe('PLAN_LIMIT_DEVELOPERS');
    expect(resp.results[2]?.ok).toBe(false);
    expect((resp.results[2] as any).code).toBe('PLAN_LIMIT_DEVELOPERS');
  });

  it('all rows fail when already at limit on bulk invite', async () => {
    const membRepo = new FakeMembershipsRepository();
    membRepo.setCommittedSeats(10); // starter limit
    const svc = makeInvitationsService(membRepo, 'starter');
    const resp = await svc.create(mkWsId(1), mkUid(1), [
      { email: 'a@a.com', role: 'developer' },
      { email: 'b@b.com', role: 'developer' },
    ]);
    expect(resp.results.every(r => !r.ok)).toBe(true);
    expect(resp.results.every(r => (r as any).code === 'PLAN_LIMIT_DEVELOPERS')).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Role change
// ---------------------------------------------------------------------------

describe('MembersService.changeRole()', () => {
  it('changes role and writes audit event', async () => {
    const membRepo = new FakeMembershipsRepository();
    membRepo.seed(makeMember({ id: mkMemId(1), role: 'developer' }));
    membRepo.setAdminCount(2);
    const audit  = new FakeAuditRepository();
    const svc    = makeMembersService(membRepo, new FakeGitIdentitiesRepository(), audit);

    const result = await svc.changeRole(mkMemId(1), mkWsId(1), mkUid(99), { role: 'manager' });
    expect(result.role).toBe('manager');

    const event = audit.log.find((e: any) => e.actionType === 'membership.role_changed');
    expect(event).toBeDefined();
    expect((event as any).priorState?.role).toBe('developer');
    expect((event as any).newState?.role).toBe('manager');
  });

  it('throws LAST_ADMIN_PROTECTION when demoting the last admin', async () => {
    const membRepo = new FakeMembershipsRepository();
    membRepo.seed(makeMember({ id: mkMemId(1), role: 'admin' }));
    membRepo.setAdminCount(1); // only one admin
    const svc = makeMembersService(membRepo, new FakeGitIdentitiesRepository());

    await expect(svc.changeRole(mkMemId(1), mkWsId(1), mkUid(99), { role: 'developer' }))
      .rejects.toMatchObject({ code: 'LAST_ADMIN_PROTECTION' });
  });

  it('allows demotion when other admins exist', async () => {
    const membRepo = new FakeMembershipsRepository();
    membRepo.seed(makeMember({ id: mkMemId(1), role: 'admin' }));
    membRepo.setAdminCount(2); // two admins
    const svc = makeMembersService(membRepo, new FakeGitIdentitiesRepository());

    await expect(svc.changeRole(mkMemId(1), mkWsId(1), mkUid(99), { role: 'manager' }))
      .resolves.toBeDefined();
  });

  it('throws MEMBERSHIP_NOT_FOUND for unknown member', async () => {
    const svc = makeMembersService(new FakeMembershipsRepository(), new FakeGitIdentitiesRepository());
    await expect(svc.changeRole(mkMemId(99), mkWsId(1), mkUid(1), { role: 'admin' }))
      .rejects.toMatchObject({ code: 'MEMBERSHIP_NOT_FOUND' });
  });
});

// ---------------------------------------------------------------------------
// Member removal
// ---------------------------------------------------------------------------

describe('MembersService.removeMember()', () => {
  it('soft-removes a member and writes audit event', async () => {
    const membRepo = new FakeMembershipsRepository();
    membRepo.seed(makeMember({ id: mkMemId(1), role: 'developer', status: 'active' }));
    membRepo.setAdminCount(1);
    const audit  = new FakeAuditRepository();
    const svc    = makeMembersService(membRepo, new FakeGitIdentitiesRepository(), audit);

    const result = await svc.removeMember(mkMemId(1), mkWsId(1), mkUid(99));
    expect(result.status).toBe('removed');

    const event = audit.log.find((e: any) => e.actionType === 'membership.removed');
    expect(event).toBeDefined();
  });

  it('throws MEMBER_ALREADY_REMOVED if status is already removed', async () => {
    const membRepo = new FakeMembershipsRepository();
    membRepo.seed(makeMember({ id: mkMemId(1), status: 'removed', role: 'developer' }));
    const svc = makeMembersService(membRepo, new FakeGitIdentitiesRepository());

    await expect(svc.removeMember(mkMemId(1), mkWsId(1), mkUid(99)))
      .rejects.toMatchObject({ code: 'MEMBER_ALREADY_REMOVED' });
  });

  it('throws LAST_ADMIN_PROTECTION when removing the last admin', async () => {
    const membRepo = new FakeMembershipsRepository();
    membRepo.seed(makeMember({ id: mkMemId(1), role: 'admin', status: 'active' }));
    membRepo.setAdminCount(1);
    const svc = makeMembersService(membRepo, new FakeGitIdentitiesRepository());

    await expect(svc.removeMember(mkMemId(1), mkWsId(1), mkUid(99)))
      .rejects.toMatchObject({ code: 'LAST_ADMIN_PROTECTION' });
  });
});

// ---------------------------------------------------------------------------
// Git identity add
// ---------------------------------------------------------------------------

describe('MembersService.addGitIdentity()', () => {
  it('links a GitHub handle and returns it', async () => {
    const membRepo = new FakeMembershipsRepository();
    membRepo.seed(makeMember({ id: mkMemId(1), status: 'active' }));
    const svc    = makeMembersService(membRepo, new FakeGitIdentitiesRepository());
    const result = await svc.addGitIdentity(mkMemId(1), mkWsId(1), mkUid(99), {
      platform: 'github', handle: 'alice',
    });
    expect(result.platform).toBe('github');
    expect(result.handle).toBe('alice');
  });

  it('links a GitLab handle with external_user_id', async () => {
    const membRepo = new FakeMembershipsRepository();
    membRepo.seed(makeMember({ id: mkMemId(1), status: 'active' }));
    const svc    = makeMembersService(membRepo, new FakeGitIdentitiesRepository());
    const result = await svc.addGitIdentity(mkMemId(1), mkWsId(1), mkUid(99), {
      platform: 'gitlab', handle: 'alice.ng', external_user_id: '987654',
    });
    expect(result.external_user_id).toBe('987654');
  });

  it('throws GIT_IDENTITY_CONFLICT when handle already exists in workspace', async () => {
    const membRepo  = new FakeMembershipsRepository();
    const gitRepo   = new FakeGitIdentitiesRepository();
    membRepo.seed(makeMember({ id: mkMemId(1), status: 'active' }));
    membRepo.seed({ id: mkMemId(2), workspace_id: mkWsId(1), user_id: mkUid(2), role: 'developer', status: 'active' });
    // Pre-seed the conflicting handle for member 2
    gitRepo.seed(makeGitRow({ id: mkGitId(10), membership_id: mkMemId(2), handle: 'alice' }));

    const svc = makeMembersService(membRepo, gitRepo);
    await expect(svc.addGitIdentity(mkMemId(1), mkWsId(1), mkUid(99), {
      platform: 'github', handle: 'alice',
    })).rejects.toMatchObject({ code: 'GIT_IDENTITY_CONFLICT' });
  });

  it('writes a git_identity.linked audit event', async () => {
    const membRepo = new FakeMembershipsRepository();
    membRepo.seed(makeMember({ id: mkMemId(1), status: 'active' }));
    const audit  = new FakeAuditRepository();
    const svc    = makeMembersService(membRepo, new FakeGitIdentitiesRepository(), audit);
    await svc.addGitIdentity(mkMemId(1), mkWsId(1), mkUid(99), { platform: 'github', handle: 'alice' });
    expect(audit.log.find((e: any) => e.actionType === 'git_identity.linked')).toBeDefined();
  });

  it('allows a member to have multiple handles (same platform)', async () => {
    const membRepo = new FakeMembershipsRepository();
    membRepo.seed(makeMember({ id: mkMemId(1), status: 'active' }));
    const svc = makeMembersService(membRepo, new FakeGitIdentitiesRepository());
    await svc.addGitIdentity(mkMemId(1), mkWsId(1), mkUid(99), { platform: 'github', handle: 'alice-personal' });
    await expect(
      svc.addGitIdentity(mkMemId(1), mkWsId(1), mkUid(99), { platform: 'github', handle: 'alice-work' }),
    ).resolves.toBeDefined(); // second handle on same platform is fine
  });
});

// ---------------------------------------------------------------------------
// Git identity list and remove
// ---------------------------------------------------------------------------

describe('MembersService git identity list + remove', () => {
  it('lists handles sorted by platform then handle', async () => {
    const membRepo = new FakeMembershipsRepository();
    const gitRepo  = new FakeGitIdentitiesRepository();
    membRepo.seed(makeMember({ id: mkMemId(1) }));
    gitRepo.seed(makeGitRow({ id: mkGitId(1), handle: 'z-bob',  platform: 'github', membership_id: mkMemId(1) }));
    gitRepo.seed(makeGitRow({ id: mkGitId(2), handle: 'a-alice', platform: 'github', membership_id: mkMemId(1) }));
    gitRepo.seed(makeGitRow({ id: mkGitId(3), handle: 'bob',     platform: 'gitlab', membership_id: mkMemId(1) }));

    const svc   = makeMembersService(membRepo, gitRepo);
    const items = await svc.listGitIdentities(mkMemId(1), mkWsId(1));

    // github first (a-alice, z-bob), then gitlab (bob)
    expect(items[0]?.handle).toBe('a-alice');
    expect(items[1]?.handle).toBe('z-bob');
    expect(items[2]?.handle).toBe('bob');
  });

  it('removes a git handle and writes audit event', async () => {
    const membRepo = new FakeMembershipsRepository();
    const gitRepo  = new FakeGitIdentitiesRepository();
    const audit    = new FakeAuditRepository();
    membRepo.seed(makeMember({ id: mkMemId(1) }));
    gitRepo.seed(makeGitRow({ id: mkGitId(1) }));

    const svc = makeMembersService(membRepo, gitRepo, audit);
    await svc.removeGitIdentity(mkGitId(1), mkWsId(1), mkUid(99));

    expect(gitRepo.deletes).toContain(mkGitId(1));
    expect(audit.log.find((e: any) => e.actionType === 'git_identity.unlinked')).toBeDefined();
  });

  it('throws GIT_IDENTITY_NOT_FOUND for unknown id', async () => {
    const svc = makeMembersService(new FakeMembershipsRepository(), new FakeGitIdentitiesRepository());
    await expect(svc.removeGitIdentity(mkGitId(99), mkWsId(1), mkUid(1)))
      .rejects.toMatchObject({ code: 'GIT_IDENTITY_NOT_FOUND' });
  });
});

// ---------------------------------------------------------------------------
// Error code catalogue
// ---------------------------------------------------------------------------

describe('Error code catalogue — member codes', () => {
  it('GIT_IDENTITY_NOT_FOUND is 404',   () => expect(new AppError('GIT_IDENTITY_NOT_FOUND').status).toBe(404));
  it('GIT_IDENTITY_CONFLICT is 409',    () => expect(new AppError('GIT_IDENTITY_CONFLICT').status).toBe(409));
  it('LAST_ADMIN_PROTECTION is 409',    () => expect(new AppError('LAST_ADMIN_PROTECTION').status).toBe(409));
  it('MEMBER_ALREADY_REMOVED is 410',   () => expect(new AppError('MEMBER_ALREADY_REMOVED').status).toBe(410));
});
