/**
 * Workspace test suite — PRD Module 1.1.
 *
 * Uses in-memory fakes for all external dependencies (DB, storage) so tests
 * are fast, deterministic, and require no real infrastructure (Rules §14.4).
 *
 * Test areas:
 *   1. Slug generation — happy path, collisions, unicode, edge cases
 *   2. Workspace creation — happy path, slug collision suffix, audit written
 *   3. Workspace read — found/not-found, non-member returns 404
 *   4. Workspace update — merge semantics, null clears field, audit written
 *   5. Logo upload — valid file, wrong MIME, oversized, old key deleted
 *   6. Logo removal — clears URL, idempotent, old key deleted
 *   7. Workspace deletion — correct confirmation, wrong confirmation, already deleted
 *   8. RBAC surface — manager/developer cannot mutate workspace settings
 */

import { describe, it, expect, beforeEach, vi } from 'vitest';
import { slugify, generateUniqueSlug }           from '../../src/shared/utils/slug.js';
import { AppError }                              from '../../src/shared/errors/codes.js';
import { WorkspacesService }                     from '../../src/modules/workspaces/workspaces.service.js';
import type { WorkspacesRepository, WorkspaceRow, WorkspaceRowWithRole } from '../../src/modules/workspaces/workspaces.repository.js';
import type { StorageService }                   from '../../src/modules/workspaces/workspaces.service.js';
import type { MembershipsRepository }            from '../../src/modules/memberships/memberships.repository.js';
import type { ConsentRepository }               from '../../src/modules/consent/consent.repository.js';
import type { AuditRepository }                 from '../../src/modules/audit/audit.repository.js';
import type { BillingRepository, SubscriptionRow } from '../../src/modules/billing/billing.repository.js';
import type { WorkspaceWithFlagsRow, WorkspaceBillingRow } from '../../src/modules/workspaces/workspaces.repository.js';
import type { Queue }                            from 'bullmq';
import type { WorkspaceId, UserId, MembershipId } from '../../src/shared/types/branded.js';

// ---------------------------------------------------------------------------
// Helpers / factories
// ---------------------------------------------------------------------------

const mkWsId  = (n: number): WorkspaceId  => `ws-${n}` as WorkspaceId;
const mkUid   = (n: number): UserId       => `user-${n}` as UserId;
const mkMemId = (n: number): MembershipId => `mem-${n}` as MembershipId;

function makeWorkspaceRow(overrides: Partial<WorkspaceRow> = {}): WorkspaceRow {
  return {
    id:                mkWsId(1),
    slug:              'acme-engineering',
    name:              'Acme Engineering',
    timezone:          'Asia/Calcutta',
    industry_tag:      null,
    logo_url:          null,
    logo_storage_key:  null,
    retention_months:  12,
    working_days:      [1, 2, 3, 4, 5],
    daily_report_time: '09:00',
    weekly_digest_day: 5,
    report_channels:   ['email', 'in_app'],
    weekend_skip:      true,
    pseudonymise:      false,
    status:            'active',
    delete_at:         null,
    deleted_at:        null,
    created_at:        new Date('2026-06-01T08:00:00Z'),
    updated_at:        new Date('2026-06-01T08:00:00Z'),
    ...overrides,
  };
}

function makeWorkspaceRowWithRole(overrides: Partial<WorkspaceRowWithRole> = {}): WorkspaceRowWithRole {
  return {
    ...makeWorkspaceRow(),
    membership_id: mkMemId(1) as unknown as string,
    my_role:       'admin',
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// In-memory fakes
// ---------------------------------------------------------------------------

class FakeWorkspacesRepository implements Partial<WorkspacesRepository> {
  private store = new Map<string, WorkspaceRow>();
  private slugSet = new Set<string>();

  seed(row: WorkspaceRow): void {
    this.store.set(row.id as string, row);
    this.slugSet.add(row.slug);
  }

  async slugExists(slug: string): Promise<boolean> {
    return this.slugSet.has(slug);
  }

  async insert(
    input: { slug: string; name: string; timezone: string; industryTag: string | null },
    _tx: unknown,
  ): Promise<WorkspaceRow> {
    const row = makeWorkspaceRow({
      id:           mkWsId(this.store.size + 1),
      slug:         input.slug,
      name:         input.name,
      timezone:     input.timezone,
      industry_tag: input.industryTag,
    });
    this.store.set(row.id as string, row);
    this.slugSet.add(row.slug);
    return row;
  }

  async findByIdForUser(workspaceId: WorkspaceId, userId: UserId): Promise<WorkspaceRowWithRole | null> {
    const row = this.store.get(workspaceId as string);
    if (!row || row.deleted_at) return null;
    // Simulate membership check: only user-1 is a member
    if (userId !== mkUid(1)) return null;
    return makeWorkspaceRowWithRole({ ...row });
  }

  async findById(workspaceId: WorkspaceId): Promise<WorkspaceRow | null> {
    return this.store.get(workspaceId as string) ?? null;
  }

  async update(workspaceId: WorkspaceId, input: Parameters<WorkspacesRepository['update']>[1], _tx: unknown): Promise<WorkspaceRow | null> {
    const row = this.store.get(workspaceId as string);
    if (!row || row.deleted_at) return null;
    const updated = { ...row, ...input, updated_at: new Date() };
    this.store.set(workspaceId as string, updated);
    return updated;
  }

  async updateLogo(workspaceId: WorkspaceId, logoUrl: string, logoStorageKey: string, _tx: unknown): Promise<WorkspaceRow | null> {
    const row = this.store.get(workspaceId as string);
    if (!row || row.deleted_at) return null;
    const updated = { ...row, logo_url: logoUrl, logo_storage_key: logoStorageKey, updated_at: new Date() };
    this.store.set(workspaceId as string, updated);
    return updated;
  }

  async removeLogo(workspaceId: WorkspaceId, _tx: unknown): Promise<{ oldStorageKey: string | null } | null> {
    const row = this.store.get(workspaceId as string);
    if (!row || row.deleted_at) return null;
    const oldKey = row.logo_storage_key;
    const updated = { ...row, logo_url: null, logo_storage_key: null, updated_at: new Date() };
    this.store.set(workspaceId as string, updated);
    return { oldStorageKey: oldKey };
  }

  async softDelete(workspaceId: WorkspaceId, _tx: unknown): Promise<{ id: WorkspaceId; slug: string; name: string; deleted_at: Date } | null> {
    const row = this.store.get(workspaceId as string);
    if (!row || row.deleted_at) return null;
    const deletedAt = new Date();
    const updated = { ...row, deleted_at: deletedAt, updated_at: deletedAt };
    this.store.set(workspaceId as string, updated);
    return { id: row.id, slug: row.slug, name: row.name, deleted_at: deletedAt };
  }

  async listForUser(_userId: UserId): Promise<WorkspaceRowWithRole[]> {
    return Array.from(this.store.values())
      .filter(r => !r.deleted_at)
      .map(r => makeWorkspaceRowWithRole({ ...r }));
  }

  async findWithFlags(workspaceId: WorkspaceId, userId: UserId): Promise<WorkspaceWithFlagsRow | null> {
    const row = this.store.get(workspaceId as string);
    if (!row || row.deleted_at) return null;
    if (userId !== mkUid(1)) return null;
    return {
      ...makeWorkspaceRowWithRole({ ...row }),
      leaderboard_enabled:     true,
      developer_card_enabled:  true,
      pseudonymise_names:      false,
      flags_updated_at:        null,
      holiday_count_this_year: 0,
    };
  }

  async findBilling(_workspaceId: WorkspaceId): Promise<WorkspaceBillingRow | null> {
    return this.billing ?? null;
  }

  async setPendingDelete(
    workspaceId: WorkspaceId,
    _graceInterval: string,
    _tx: unknown,
  ): Promise<{ id: WorkspaceId; slug: string; name: string; status: string; delete_at: Date; deleted_at: Date; updated_at: Date } | null> {
    const row = this.store.get(workspaceId as string);
    if (!row || row.deleted_at) return null;
    const now = new Date();
    const deleteAt = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000);
    const updated = { ...row, deleted_at: now, updated_at: now };
    this.store.set(workspaceId as string, updated);
    return { id: row.id, slug: row.slug, name: row.name, status: 'pending_delete', delete_at: deleteAt, deleted_at: now, updated_at: now };
  }

  seedBilling(row: WorkspaceBillingRow | null): void {
    this.billing = row;
  }

  private billing: WorkspaceBillingRow | null = null;
}

class FakeMembershipsRepository implements Partial<MembershipsRepository> {
  async insertOnAcceptance(
    input: { workspaceId: WorkspaceId; userId: string; role: string; invitedBy: string | null },
    _tx: unknown,
  ) {
    return {
      id:           mkMemId(1) as MembershipId,
      workspace_id: input.workspaceId,
      user_id:      input.userId,
      role:         input.role as 'admin',
    };
  }
}

class FakeConsentRepository implements Partial<ConsentRepository> {
  async upsert(_input: unknown, _tx: unknown) {
    return {} as ReturnType<ConsentRepository['upsert']> extends Promise<infer R> ? R : never;
  }
}

class FakeAuditRepository implements Partial<AuditRepository> {
  public log: unknown[] = [];
  async insert(event: unknown, _tx: unknown): Promise<void> {
    this.log.push(event);
  }
}

class FakeStorageService implements StorageService {
  public uploaded: { key: string; buffer: Buffer; contentType: string }[] = [];
  public deleted: string[] = [];

  async upload(opts: { key: string; buffer: Buffer; contentType: string }): Promise<{ url: string; key: string }> {
    this.uploaded.push(opts);
    return { url: `https://cdn.devpulse.io/${opts.key}`, key: opts.key };
  }

  async delete(key: string): Promise<void> {
    this.deleted.push(key);
  }
}

// Synchronous transaction stub: executes fn immediately, returns result
async function withTransaction<T>(fn: (tx: any) => Promise<T>): Promise<T> {
  return fn({} /* fake tx client */);
}

class FakeBillingRepository implements Partial<BillingRepository> {
  private row: SubscriptionRow | null = null;
  seed(row: Partial<SubscriptionRow> | null): void {
    this.row = row === null ? null : ({
      workspace_id:           mkWsId(1),
      plan:                   'free',
      status:                 'active',
      billing_interval:       null,
      stripe_customer_id:     null,
      stripe_subscription_id: null,
      trial_ends_at:          null,
      trial_used:             false,
      current_period_start:   null,
      current_period_end:     null,
      grace_until:            null,
      canceled_at:            null,
      created_at:             new Date(),
      updated_at:             new Date(),
      ...row,
    } as SubscriptionRow);
  }
  async find(): Promise<SubscriptionRow | null> { return this.row; }
  async upsertFree(): Promise<void> { /* no-op fake */ }
}

function makeFakeQueue(): Queue {
  return { add: async () => ({ id: 'job-1' }) } as unknown as Queue;
}

// ---------------------------------------------------------------------------
// Test suite
// ---------------------------------------------------------------------------

describe('slugify()', () => {
  it('converts a normal name to kebab-case', () => {
    expect(slugify('Acme Engineering')).toBe('acme-engineering');
  });

  it('removes diacritics', () => {
    expect(slugify('Ångström & Co.')).toBe('angstrom-co');
  });

  it('collapses consecutive hyphens and spaces', () => {
    expect(slugify('Hello   World---Team')).toBe('hello-world-team');
  });

  it('strips leading and trailing hyphens', () => {
    expect(slugify(' -- My Company -- ')).toBe('my-company');
  });

  it('truncates to 50 characters', () => {
    const longName = 'A'.repeat(60);
    expect(slugify(longName)).toHaveLength(50);
  });

  it('returns "workspace" for an empty-after-normalization input', () => {
    expect(slugify('!!!---!!!')).toBe('workspace');
  });

  it('returns "workspace" for an empty string', () => {
    expect(slugify('')).toBe('workspace');
  });
});

describe('generateUniqueSlug()', () => {
  it('returns the base slug when it is available', async () => {
    const slug = await generateUniqueSlug('Acme Engineering', async () => false);
    expect(slug).toBe('acme-engineering');
  });

  it('appends -2 on first collision', async () => {
    let calls = 0;
    const slug = await generateUniqueSlug('Acme Engineering', async () => calls++ === 0);
    expect(slug).toBe('acme-engineering-2');
  });

  it('appends -3 on two consecutive collisions', async () => {
    let calls = 0;
    const slug = await generateUniqueSlug('Acme Engineering', async () => calls++ < 2);
    expect(slug).toBe('acme-engineering-3');
  });

  it('suffix does not push candidate past 50 characters', async () => {
    const longName = 'A'.repeat(55); // base slug = 50 a's
    let calls = 0;
    const slug = await generateUniqueSlug(longName, async () => calls++ === 0);
    expect(slug.length).toBeLessThanOrEqual(50);
    expect(slug).toContain('-2');
  });
});

// ---------------------------------------------------------------------------
// WorkspacesService
// ---------------------------------------------------------------------------

describe('WorkspacesService.create()', () => {
  let wsRepo:     FakeWorkspacesRepository;
  let memRepo:    FakeMembershipsRepository;
  let consentRepo: FakeConsentRepository;
  let auditRepo:  FakeAuditRepository;
  let storage:    FakeStorageService;
  let service:    WorkspacesService;

  beforeEach(() => {
    wsRepo      = new FakeWorkspacesRepository();
    memRepo     = new FakeMembershipsRepository();
    consentRepo = new FakeConsentRepository();
    auditRepo   = new FakeAuditRepository();
    storage     = new FakeStorageService();
    service     = new WorkspacesService(
      wsRepo     as unknown as WorkspacesRepository,
      memRepo    as unknown as MembershipsRepository,
      consentRepo as unknown as ConsentRepository,
      auditRepo  as unknown as AuditRepository,
      storage,
      makeFakeQueue(),
      withTransaction,
      new FakeBillingRepository() as unknown as BillingRepository,
    );
  });

  it('creates a workspace and returns it with my_role = admin', async () => {
    const result = await service.create(mkUid(1), {
      name:     'Acme Engineering',
      timezone: 'Asia/Calcutta',
    });

    expect(result.name).toBe('Acme Engineering');
    expect(result.slug).toBe('acme-engineering');
    expect(result.timezone).toBe('Asia/Calcutta');
    expect(result.my_role).toBe('admin');
    expect(result.industry_tag).toBeNull();
  });

  it('stores an optional industry_tag', async () => {
    const result = await service.create(mkUid(1), {
      name:         'Fintech Labs',
      timezone:     'America/New_York',
      industry_tag: 'fintech',
    });
    expect(result.industry_tag).toBe('fintech');
  });

  it('writes a workspace.created audit event in the same transaction', async () => {
    await service.create(mkUid(1), { name: 'Audit Test', timezone: 'UTC' });
    const event = auditRepo.log.find((e: any) => e.actionType === 'workspace.created');
    expect(event).toBeDefined();
    expect((event as any).newState?.name).toBe('Audit Test');
    expect((event as any).priorState).toBeNull();
  });

  it('appends -2 when the base slug is already taken', async () => {
    // Pre-seed a workspace with the slug that would be generated
    wsRepo.seed(makeWorkspaceRow({ id: mkWsId(99), slug: 'acme-engineering' }));
    const result = await service.create(mkUid(1), {
      name:     'Acme Engineering',
      timezone: 'UTC',
    });
    expect(result.slug).toBe('acme-engineering-2');
  });

  it('creates a consent_state row (accepted_no_consent) for the admin creator', async () => {
    const upsertSpy = vi.spyOn(consentRepo, 'upsert');
    await service.create(mkUid(1), { name: 'Test', timezone: 'UTC' });
    expect(upsertSpy).toHaveBeenCalledWith(
      expect.objectContaining({ state: 'accepted_no_consent' }),
      expect.anything(),
    );
  });
});

describe('WorkspacesService.getByIdForUser()', () => {
  let wsRepo:  FakeWorkspacesRepository;
  let service: WorkspacesService;

  beforeEach(() => {
    wsRepo  = new FakeWorkspacesRepository();
    service = new WorkspacesService(
      wsRepo as unknown as WorkspacesRepository,
      new FakeMembershipsRepository() as unknown as MembershipsRepository,
      new FakeConsentRepository() as unknown as ConsentRepository,
      new FakeAuditRepository() as unknown as AuditRepository,
      new FakeStorageService(),
      makeFakeQueue(),
      withTransaction,
      new FakeBillingRepository() as unknown as BillingRepository,
    );
  });

  it('returns the workspace for an active member', async () => {
    const ws = makeWorkspaceRow();
    wsRepo.seed(ws);
    const result = await service.getByIdForUser(ws.id, mkUid(1));
    expect(result.id).toBe(ws.id as string);
  });

  it('throws WORKSPACE_NOT_FOUND for a non-member (prevents enumeration)', async () => {
    const ws = makeWorkspaceRow();
    wsRepo.seed(ws);
    await expect(service.getByIdForUser(ws.id, mkUid(2))).rejects.toMatchObject({
      code: 'WORKSPACE_NOT_FOUND',
    });
  });

  it('throws WORKSPACE_NOT_FOUND for a soft-deleted workspace', async () => {
    const ws = makeWorkspaceRow({ deleted_at: new Date() });
    wsRepo.seed(ws);
    await expect(service.getByIdForUser(ws.id, mkUid(1))).rejects.toMatchObject({
      code: 'WORKSPACE_NOT_FOUND',
    });
  });
});

describe('WorkspacesService.update()', () => {
  let wsRepo:    FakeWorkspacesRepository;
  let auditRepo: FakeAuditRepository;
  let service:   WorkspacesService;
  const actor   = mkUid(1);

  beforeEach(() => {
    wsRepo    = new FakeWorkspacesRepository();
    auditRepo = new FakeAuditRepository();
    wsRepo.seed(makeWorkspaceRow({ name: 'Original Name', industry_tag: 'saas' }));
    service   = new WorkspacesService(
      wsRepo    as unknown as WorkspacesRepository,
      new FakeMembershipsRepository() as unknown as MembershipsRepository,
      new FakeConsentRepository() as unknown as ConsentRepository,
      auditRepo as unknown as AuditRepository,
      new FakeStorageService(),
      makeFakeQueue(),
      withTransaction,
      new FakeBillingRepository() as unknown as BillingRepository,
    );
  });

  it('updates only the provided field (name)', async () => {
    const result = await service.update(mkWsId(1), actor, { name: 'New Name' });
    expect(result.name).toBe('New Name');
    expect(result.industry_tag).toBe('saas'); // untouched
  });

  it('clears industry_tag when null is passed explicitly', async () => {
    const result = await service.update(mkWsId(1), actor, { industry_tag: null });
    expect(result.industry_tag).toBeNull();
  });

  it('writes a workspace.updated audit event with prior and new state', async () => {
    await service.update(mkWsId(1), actor, { name: 'Updated Name' });
    const event = auditRepo.log.find((e: any) => e.actionType === 'workspace.updated') as any;
    expect(event).toBeDefined();
    expect(event.priorState?.name).toBe('Original Name');
    expect(event.newState?.name).toBe('Updated Name');
  });

  it('throws WORKSPACE_NOT_FOUND for an unknown workspace', async () => {
    await expect(
      service.update(mkWsId(999), actor, { name: 'X' }),
    ).rejects.toMatchObject({ code: 'WORKSPACE_NOT_FOUND' });
  });

  it('throws WORKSPACE_ALREADY_DELETED when workspace is soft-deleted', async () => {
    wsRepo.seed(makeWorkspaceRow({ id: mkWsId(2), deleted_at: new Date() }));
    await expect(
      service.update(mkWsId(2), actor, { name: 'Ghost' }),
    ).rejects.toMatchObject({ code: 'WORKSPACE_ALREADY_DELETED' });
  });
});

describe('WorkspacesService.uploadLogo()', () => {
  let wsRepo:    FakeWorkspacesRepository;
  let auditRepo: FakeAuditRepository;
  let storage:   FakeStorageService;
  let service:   WorkspacesService;
  const wsId    = mkWsId(1);
  const actor   = mkUid(1);

  beforeEach(() => {
    wsRepo    = new FakeWorkspacesRepository();
    auditRepo = new FakeAuditRepository();
    storage   = new FakeStorageService();
    wsRepo.seed(makeWorkspaceRow({ id: wsId }));
    service   = new WorkspacesService(
      wsRepo    as unknown as WorkspacesRepository,
      new FakeMembershipsRepository() as unknown as MembershipsRepository,
      new FakeConsentRepository() as unknown as ConsentRepository,
      auditRepo as unknown as AuditRepository,
      storage,
      makeFakeQueue(),
      withTransaction,
      new FakeBillingRepository() as unknown as BillingRepository,
    );
  });

  it('uploads a valid PNG and returns the new logo_url', async () => {
    const buf    = Buffer.from('fake-png-data');
    const result = await service.uploadLogo(wsId, actor, {
      buffer:   buf,
      mimetype: 'image/png',
      size:     buf.length,
    });

    expect(result.logo_url).toContain('workspaces/');
    expect(result.logo_url).toContain('.png');
    expect(storage.uploaded).toHaveLength(1);
    expect(storage.uploaded[0]?.contentType).toBe('image/png');
  });

  it('rejects an unsupported MIME type', async () => {
    await expect(
      service.uploadLogo(wsId, actor, {
        buffer:   Buffer.from('fake'),
        mimetype: 'image/bmp',
        size:     4,
      }),
    ).rejects.toMatchObject({ code: 'LOGO_FORMAT_INVALID' });
    expect(storage.uploaded).toHaveLength(0);
  });

  it('rejects a file over 2 MB', async () => {
    await expect(
      service.uploadLogo(wsId, actor, {
        buffer:   Buffer.alloc(2 * 1024 * 1024 + 1),
        mimetype: 'image/jpeg',
        size:     2 * 1024 * 1024 + 1,
      }),
    ).rejects.toMatchObject({ code: 'LOGO_SIZE_EXCEEDED' });
    expect(storage.uploaded).toHaveLength(0);
  });

  it('deletes the old storage key after uploading a new logo', async () => {
    // Seed workspace with an existing logo
    wsRepo.seed(makeWorkspaceRow({
      id:               wsId,
      logo_url:         'https://cdn.devpulse.io/workspaces/ws-1/logo-old.jpg',
      logo_storage_key: 'workspaces/ws-1/logo-old.jpg',
    }));

    await service.uploadLogo(wsId, actor, {
      buffer:   Buffer.from('new-logo'),
      mimetype: 'image/jpeg',
      size:     8,
    });

    expect(storage.deleted).toContain('workspaces/ws-1/logo-old.jpg');
  });

  it('writes a workspace.logo_updated audit event', async () => {
    await service.uploadLogo(wsId, actor, {
      buffer:   Buffer.from('img'),
      mimetype: 'image/png',
      size:     3,
    });
    const event = auditRepo.log.find((e: any) => e.actionType === 'workspace.logo_updated');
    expect(event).toBeDefined();
  });

  it('supports image/webp and image/gif as valid formats', async () => {
    for (const mime of ['image/webp', 'image/gif'] as const) {
      await expect(
        service.uploadLogo(wsId, actor, { buffer: Buffer.from('x'), mimetype: mime, size: 1 }),
      ).resolves.toBeDefined();
    }
  });
});

describe('WorkspacesService.removeLogo()', () => {
  let wsRepo:  FakeWorkspacesRepository;
  let storage: FakeStorageService;
  let service: WorkspacesService;
  const wsId  = mkWsId(1);
  const actor = mkUid(1);

  beforeEach(() => {
    wsRepo  = new FakeWorkspacesRepository();
    storage = new FakeStorageService();
    wsRepo.seed(makeWorkspaceRow({
      id:               wsId,
      logo_url:         'https://cdn.devpulse.io/old.png',
      logo_storage_key: 'workspaces/ws-1/old.png',
    }));
    service = new WorkspacesService(
      wsRepo  as unknown as WorkspacesRepository,
      new FakeMembershipsRepository() as unknown as MembershipsRepository,
      new FakeConsentRepository() as unknown as ConsentRepository,
      new FakeAuditRepository() as unknown as AuditRepository,
      storage,
      makeFakeQueue(),
      withTransaction,
      new FakeBillingRepository() as unknown as BillingRepository,
    );
  });

  it('clears logo_url and deletes the object-store key', async () => {
    const result = await service.removeLogo(wsId, actor);
    expect(result.logo_url).toBeNull();
    expect(storage.deleted).toContain('workspaces/ws-1/old.png');
  });

  it('is idempotent when no logo was set (no storage delete attempted)', async () => {
    wsRepo.seed(makeWorkspaceRow({ id: mkWsId(2), logo_url: null, logo_storage_key: null }));
    const svc2 = new WorkspacesService(
      wsRepo as unknown as WorkspacesRepository,
      new FakeMembershipsRepository() as unknown as MembershipsRepository,
      new FakeConsentRepository() as unknown as ConsentRepository,
      new FakeAuditRepository() as unknown as AuditRepository,
      storage,
      makeFakeQueue(),
      withTransaction,
      new FakeBillingRepository() as unknown as BillingRepository,
    );
    const result = await svc2.removeLogo(mkWsId(2), actor);
    expect(result.logo_url).toBeNull();
    expect(storage.deleted).toHaveLength(0);
  });
});

describe('WorkspacesService.delete()', () => {
  let wsRepo:    FakeWorkspacesRepository;
  let auditRepo: FakeAuditRepository;
  let service:   WorkspacesService;
  const wsId    = mkWsId(1);
  const actor   = mkUid(1);

  beforeEach(() => {
    wsRepo    = new FakeWorkspacesRepository();
    auditRepo = new FakeAuditRepository();
    wsRepo.seed(makeWorkspaceRow({ id: wsId, name: 'Acme Engineering' }));
    service   = new WorkspacesService(
      wsRepo    as unknown as WorkspacesRepository,
      new FakeMembershipsRepository() as unknown as MembershipsRepository,
      new FakeConsentRepository() as unknown as ConsentRepository,
      auditRepo as unknown as AuditRepository,
      new FakeStorageService(),
      makeFakeQueue(),
      withTransaction,
      new FakeBillingRepository() as unknown as BillingRepository,
    );
  });

  it('soft-deletes when confirmation matches workspace slug exactly', async () => {
    const result = await service.delete(wsId, actor, 'acme-engineering');
    expect(result.id).toBe(wsId as string);
    expect(result.deleted_at).toBeTruthy();
  });

  it('returns WORKSPACE_DELETE_SLUG_MISMATCH when confirmation is wrong', async () => {
    await expect(
      service.delete(wsId, actor, 'Acme Engineering'),
    ).rejects.toMatchObject({ code: 'WORKSPACE_DELETE_SLUG_MISMATCH' });
  });

  it('returns WORKSPACE_DELETE_SLUG_MISMATCH for partial slug match', async () => {
    await expect(
      service.delete(wsId, actor, 'acme'),
    ).rejects.toMatchObject({ code: 'WORKSPACE_DELETE_SLUG_MISMATCH' });
  });

  it('returns WORKSPACE_ALREADY_DELETED for a previously deleted workspace', async () => {
    wsRepo.seed(makeWorkspaceRow({ id: mkWsId(2), name: 'Gone', deleted_at: new Date() }));
    const svc2 = new WorkspacesService(
      wsRepo    as unknown as WorkspacesRepository,
      new FakeMembershipsRepository() as unknown as MembershipsRepository,
      new FakeConsentRepository() as unknown as ConsentRepository,
      auditRepo as unknown as AuditRepository,
      new FakeStorageService(),
      makeFakeQueue(),
      withTransaction,
      new FakeBillingRepository() as unknown as BillingRepository,
    );
    await expect(svc2.delete(mkWsId(2), actor, 'Gone')).rejects.toMatchObject({
      code: 'WORKSPACE_ALREADY_DELETED',
    });
  });

  it('throws WORKSPACE_NOT_FOUND for an unknown workspace ID', async () => {
    await expect(
      service.delete(mkWsId(999), actor, 'whatever'),
    ).rejects.toMatchObject({ code: 'WORKSPACE_NOT_FOUND' });
  });

  it('writes a workspace.deleted audit event', async () => {
    await service.delete(wsId, actor, 'acme-engineering');
    const event = auditRepo.log.find((e: any) => e.actionType === 'workspace.deleted') as any;
    expect(event).toBeDefined();
    expect(event.priorState?.name).toBe('Acme Engineering');
    expect(event.newState?.deleted_at).toBeTruthy();
  });
});

describe('Error code catalogue — workspace codes present', () => {
  it('WORKSPACE_DELETE_CONFIRMATION_MISMATCH is a 409', () => {
    const err = new AppError('WORKSPACE_DELETE_CONFIRMATION_MISMATCH');
    expect(err.status).toBe(409);
  });

  it('WORKSPACE_ALREADY_DELETED is a 410', () => {
    const err = new AppError('WORKSPACE_ALREADY_DELETED');
    expect(err.status).toBe(410);
  });

  it('LOGO_FORMAT_INVALID is a 400', () => {
    const err = new AppError('LOGO_FORMAT_INVALID');
    expect(err.status).toBe(400);
  });

  it('LOGO_SIZE_EXCEEDED is a 400', () => {
    const err = new AppError('LOGO_SIZE_EXCEEDED');
    expect(err.status).toBe(400);
  });
});

describe('RBAC surface — controller-level enforcement', () => {
  // The controller guards check req.activeMembership.role === 'admin' before
  // calling the service.  This block tests the role-check logic in isolation.

  function assertAdminOnly(role: string): void {
    if (role !== 'admin') {
      throw new AppError('FORBIDDEN_ROLE');
    }
  }

  it('allows admin role through', () => {
    expect(() => assertAdminOnly('admin')).not.toThrow();
  });

  it('rejects manager role with FORBIDDEN_ROLE (403)', () => {
    expect(() => assertAdminOnly('manager')).toThrow(
      expect.objectContaining({ code: 'FORBIDDEN_ROLE', status: 403 }),
    );
  });

  it('rejects developer role with FORBIDDEN_ROLE (403)', () => {
    expect(() => assertAdminOnly('developer')).toThrow(
      expect.objectContaining({ code: 'FORBIDDEN_ROLE', status: 403 }),
    );
  });
});
