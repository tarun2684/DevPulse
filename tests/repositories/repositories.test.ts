/**
 * Repository selection test suite — PRD Module 1.5.
 *
 * Uses in-memory fakes so tests are fast and require no real DB or network
 * (Rules §14.4 — prefer fakes over mocks for external services).
 *
 * Test areas:
 *   1. Plan limits — getRepoLimit, StubPlanResolver
 *   2. Sync repositories — happy path, empty result, preserves monitored flag
 *   3. Update single repository — enable (plan ok), enable (plan exceeded), disable
 *   4. Bulk monitor — all succeed, plan limit blocks entire batch, partial (per-repo errors)
 *   5. Bot accounts — add (success, duplicate), list, remove
 *   6. Audit events — monitored/unmonitored/sync/bot events written in same tx
 *   7. Plan limit error shape — includes limit, current, upgrade_to
 *   8. Error code HTTP statuses
 */

import { describe, it, expect, beforeEach } from 'vitest';
import {
  getRepoLimit,
  nextTier,
  StubPlanResolver,
} from '../../src/shared/billing/plan-limits.js';
import { AppError }                           from '../../src/shared/errors/codes.js';
import { RepositoriesService }                from '../../src/modules/repositories/repositories.service.js';
import type { RepositoriesRepository, RepositoryRow, RepositoryId } from '../../src/modules/repositories/repositories.repository.js';
import type { BotAccountsRepository, BotAccountRow, BotAccountId }  from '../../src/modules/repositories/bot-accounts.repository.js';
import type { IntegrationsRepository, IntegrationRow, IntegrationId } from '../../src/modules/integrations/integrations.repository.js';
import type { AuditRepository }               from '../../src/modules/audit/audit.repository.js';
import type { SecretsVault }                  from '../../src/shared/secrets/vault.js';
import type { GitHubClient }                  from '../../src/modules/integrations/github.client.js';
import type { GitLabClient }                  from '../../src/modules/integrations/gitlab.client.js';
import type { WebhooksService }               from '../../src/modules/webhooks/webhooks.service.js';
import type { WorkspaceId, UserId }           from '../../src/shared/types/branded.js';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const mkWsId    = (n: number) => `ws-${n}`     as WorkspaceId;
const mkUid     = (n: number) => `user-${n}`   as UserId;
const mkRepoId  = (n: number) => `repo-${n}`   as RepositoryId;
const mkIntId   = (n: number) => `int-${n}`    as IntegrationId;
const mkBotId   = (n: number) => `bot-${n}`    as BotAccountId;

function makeRepoRow(overrides: Partial<RepositoryRow> = {}): RepositoryRow {
  return {
    id:             mkRepoId(1),
    workspace_id:   mkWsId(1),
    integration_id: mkIntId(1),
    platform:       'github',
    external_id:    '123',
    name:           'acme/api',
    description:    null,
    default_branch: 'main',
    html_url:       'https://github.com/acme/api',
    is_archived:    false,
    is_fork:        false,
    is_private:     true,
    monitored:      false,
    unmonitored_at: null,
    last_sync_at:   null,
    health:         'healthy',
    created_at:     new Date(),
    updated_at:     new Date(),
    ...overrides,
  };
}

function makeIntegrationRow(overrides: Partial<IntegrationRow> = {}): IntegrationRow {
  return {
    id:                   mkIntId(1),
    workspace_id:         mkWsId(1),
    platform:             'github',
    scope:                'org',
    external_account_id:  '12345678',
    external_account_name: 'acme-corp',
    external_account_url: 'https://github.com/acme-corp',
    avatar_url:           null,
    token_ref:            'workspaces/ws-1/integrations/int-1',
    token_type:           'oauth',
    health:               'connected',
    last_health_check_at: null,
    last_used_at:         null,
    disconnected_at:      null,
    installed_at:         new Date(),
    updated_at:           new Date(),
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// Fakes
// ---------------------------------------------------------------------------

class FakeRepoRepository implements Partial<RepositoriesRepository> {
  private store = new Map<string, RepositoryRow>();
  public upsertCalls: unknown[] = [];
  public updateCalls: Array<{ id: RepositoryId; monitored: boolean }> = [];
  private monitoredCount = 0;

  seed(row: RepositoryRow): void {
    this.store.set(row.id as string, row);
    if (row.monitored) this.monitoredCount++;
  }

  seedMonitoredCount(n: number): void { this.monitoredCount = n; }

  async bulkUpsert(input: Parameters<RepositoriesRepository['bulkUpsert']>[0], _tx: unknown): Promise<RepositoryRow[]> {
    this.upsertCalls.push(input);
    return input.externalIds.map((extId, i) => makeRepoRow({
      external_id: extId,
      name:        input.names[i] ?? extId,
      monitored:   false,
    }));
  }

  async findById(id: RepositoryId): Promise<RepositoryRow | null> {
    return this.store.get(id as string) ?? null;
  }

  async listForIntegration(_intId: IntegrationId, _wsId: WorkspaceId, filters: { pageSize?: number }): Promise<RepositoryRow[]> {
    return Array.from(this.store.values()).slice(0, filters.pageSize ?? 50);
  }

  async listForWorkspace(_wsId: WorkspaceId, filters: { pageSize?: number }): Promise<RepositoryRow[]> {
    return Array.from(this.store.values()).slice(0, filters.pageSize ?? 50);
  }

  async setMonitored(id: RepositoryId, _wsId: WorkspaceId, monitored: boolean, _tx: unknown): Promise<RepositoryRow | null> {
    this.updateCalls.push({ id, monitored });
    const row = this.store.get(id as string);
    if (!row) return null;
    const updated = { ...row, monitored, unmonitored_at: monitored ? null : new Date(), updated_at: new Date() };
    this.store.set(id as string, updated);
    if (monitored) this.monitoredCount++;
    else this.monitoredCount = Math.max(0, this.monitoredCount - 1);
    return updated;
  }

  async countMonitored(_wsId: WorkspaceId): Promise<number> {
    return this.monitoredCount;
  }
}

class FakeBotRepository implements Partial<BotAccountsRepository> {
  private store = new Map<string, BotAccountRow>();
  private identifiers = new Set<string>();

  async insert(input: Parameters<BotAccountsRepository['insert']>[0], _tx: unknown): Promise<BotAccountRow> {
    if (this.identifiers.has(input.identifier.toLowerCase())) {
      throw new AppError('BOT_ACCOUNT_ALREADY_EXISTS');
    }
    const row: BotAccountRow = {
      id:           mkBotId(this.store.size + 1),
      workspace_id: input.workspaceId,
      identifier:   input.identifier,
      note:         input.note,
      created_by:   input.createdBy,
      created_at:   new Date(),
    };
    this.store.set(row.id as string, row);
    this.identifiers.add(input.identifier.toLowerCase());
    return row;
  }

  async findById(id: BotAccountId): Promise<BotAccountRow | null> {
    return this.store.get(id as string) ?? null;
  }

  async listForWorkspace(): Promise<BotAccountRow[]> {
    return Array.from(this.store.values()).sort((a, b) => a.identifier.localeCompare(b.identifier));
  }

  async delete(id: BotAccountId, _wsId: WorkspaceId, _tx: unknown): Promise<BotAccountRow | null> {
    const row = this.store.get(id as string);
    if (!row) return null;
    this.store.delete(id as string);
    this.identifiers.delete(row.identifier.toLowerCase());
    return row;
  }
}

class FakeIntegrationsRepository implements Partial<IntegrationsRepository> {
  private row: IntegrationRow | null = null;
  seed(r: IntegrationRow): void { this.row = r; }
  async findById(): Promise<IntegrationRow | null> { return this.row; }
}

class FakeAuditRepository implements Partial<AuditRepository> {
  public log: unknown[] = [];
  async insert(event: unknown, _tx: unknown): Promise<void> { this.log.push(event); }
}

class FakeVault implements Partial<SecretsVault> {
  async retrieve(_ref: string): Promise<string> { return 'fake-token'; }
}

/** Produces a fixed batch of repos via the async generator protocol. */
function makeGitHubClientWithRepos(repos: Array<{ id: number; full_name: string }>) {
  async function* gen() {
    yield repos.map(r => ({
      id: r.id, full_name: r.full_name, name: r.full_name.split('/')[1] ?? r.full_name,
      description: null, default_branch: 'main', archived: false, fork: false, private: true,
      html_url: `https://github.com/${r.full_name}`, pushed_at: null,
    }));
  }

  return {
    listReposForUser: gen,
    listReposForOrg:  gen,
    buildAuthUrl: (state: string) => `https://github.com?state=${state}`,
    checkHealth:  async () => 'connected' as const,
  } as unknown as GitHubClient;
}

function makeGitLabClient(): GitLabClient {
  return {
    listProjectsForUser:  (async function*() {})(),
    listProjectsForGroup: (async function*() {})(),
  } as unknown as GitLabClient;
}

async function withTransaction<T>(fn: (tx: any) => Promise<T>): Promise<T> {
  return fn({});
}

function makeWebhooksService(): WebhooksService {
  return {
    provision:        async () => ({ id: 'wh-1' }),
    listForRepository: async () => [],
    deregister:        async () => {},
  } as unknown as WebhooksService;
}

function makeService(opts: {
  repoRepo?:    FakeRepoRepository;
  botRepo?:     FakeBotRepository;
  intRepo?:     FakeIntegrationsRepository;
  auditRepo?:   FakeAuditRepository;
  vault?:       FakeVault;
  githubClient?: GitHubClient;
  plan?:        ConstructorParameters<typeof StubPlanResolver>[0];
} = {}) {
  const integration = makeIntegrationRow();
  const intRepo     = opts.intRepo ?? new FakeIntegrationsRepository();
  if (!opts.intRepo) (intRepo as FakeIntegrationsRepository).seed(integration);

  return new RepositoriesService(
    (opts.repoRepo    ?? new FakeRepoRepository()) as unknown as RepositoriesRepository,
    (opts.botRepo     ?? new FakeBotRepository())  as unknown as BotAccountsRepository,
    intRepo                                        as unknown as IntegrationsRepository,
    (opts.auditRepo   ?? new FakeAuditRepository()) as unknown as AuditRepository,
    (opts.vault       ?? new FakeVault())           as unknown as SecretsVault,
    (opts.githubClient ?? makeGitHubClientWithRepos([])) as unknown as GitHubClient,
    makeGitLabClient(),
    makeWebhooksService(),
    new StubPlanResolver(opts.plan ?? 'growth'),
    withTransaction,
    async () => {},
    async () => {},
    async () => ({ id: 'backfill-1' }),
  );
}

// ---------------------------------------------------------------------------
// Plan limits
// ---------------------------------------------------------------------------

describe('plan limits', () => {
  it('free plan has a repo limit of 1', () => {
    expect(getRepoLimit('free')).toBe(1);
  });

  it('starter and growth are unlimited (-1)', () => {
    expect(getRepoLimit('starter')).toBe(-1);
    expect(getRepoLimit('growth')).toBe(-1);
  });

  it('nextTier returns the correct upgrade path', () => {
    expect(nextTier('free')).toBe('starter');
    expect(nextTier('starter')).toBe('growth');
    expect(nextTier('growth')).toBeNull();
  });

  it('StubPlanResolver returns the configured plan', async () => {
    const resolver = new StubPlanResolver('free');
    expect(await resolver.resolvePlan(mkWsId(1))).toBe('free');
  });
});

// ---------------------------------------------------------------------------
// Sync
// ---------------------------------------------------------------------------

describe('RepositoriesService.sync()', () => {
  it('bulk-upserts all repos and returns summary', async () => {
    const repoRepo = new FakeRepoRepository();
    const ghClient = makeGitHubClientWithRepos([
      { id: 1, full_name: 'acme/api' },
      { id: 2, full_name: 'acme/web' },
    ]);
    const service  = makeService({ repoRepo, githubClient: ghClient });

    const result = await service.sync(mkIntId(1), mkWsId(1), mkUid(1));

    expect(result.synced).toBe(2);
    expect(repoRepo.upsertCalls).toHaveLength(1);
  });

  it('returns zero counts for an empty repo list', async () => {
    const service = makeService({ githubClient: makeGitHubClientWithRepos([]) });
    const result  = await service.sync(mkIntId(1), mkWsId(1), mkUid(1));
    expect(result.synced).toBe(0);
    expect(result.added).toBe(0);
  });

  it('preserves monitored flag — never passed to bulkUpsert SET clause', async () => {
    // The upsert SQL explicitly excludes monitored from the DO UPDATE.
    // We verify the input to bulkUpsert does NOT carry a monitored field.
    const repoRepo = new FakeRepoRepository();
    const ghClient = makeGitHubClientWithRepos([{ id: 1, full_name: 'acme/api' }]);
    const service  = makeService({ repoRepo, githubClient: ghClient });

    await service.sync(mkIntId(1), mkWsId(1), mkUid(1));
    const call = repoRepo.upsertCalls[0] as Record<string, unknown>;
    expect(Object.keys(call)).not.toContain('monitored');
  });

  it('throws INTEGRATION_NOT_FOUND for unknown integration', async () => {
    const intRepo = new FakeIntegrationsRepository(); // no seed
    const service = makeService({ intRepo });
    await expect(service.sync(mkIntId(99), mkWsId(1), mkUid(1)))
      .rejects.toMatchObject({ code: 'INTEGRATION_NOT_FOUND' });
  });

  it('writes a repository.sync audit event', async () => {
    const audit    = new FakeAuditRepository();
    const ghClient = makeGitHubClientWithRepos([{ id: 1, full_name: 'acme/api' }]);
    const service  = makeService({ auditRepo: audit, githubClient: ghClient });

    await service.sync(mkIntId(1), mkWsId(1), mkUid(1));
    expect(audit.log.find((e: any) => e.actionType === 'repository.sync')).toBeDefined();
  });
});

// ---------------------------------------------------------------------------
// Update single repo (monitored toggle)
// ---------------------------------------------------------------------------

describe('RepositoriesService.updateRepository()', () => {
  it('enables monitoring when plan allows', async () => {
    const repoRepo = new FakeRepoRepository();
    repoRepo.seed(makeRepoRow({ id: mkRepoId(1), monitored: false }));
    const service  = makeService({ repoRepo, plan: 'growth' });

    const result = await service.updateRepository(mkRepoId(1), mkWsId(1), mkUid(1), { monitored: true });
    expect(result.monitored).toBe(true);
  });

  it('throws PLAN_LIMIT_REPOS when free plan already at limit', async () => {
    const repoRepo = new FakeRepoRepository();
    repoRepo.seed(makeRepoRow({ id: mkRepoId(1), monitored: false }));
    repoRepo.seedMonitoredCount(1); // already at limit
    const service  = makeService({ repoRepo, plan: 'free' });

    await expect(
      service.updateRepository(mkRepoId(1), mkWsId(1), mkUid(1), { monitored: true }),
    ).rejects.toMatchObject({ code: 'PLAN_LIMIT_REPOS' });
  });

  it('PLAN_LIMIT_REPOS error includes limit, current, upgrade_to', async () => {
    const repoRepo = new FakeRepoRepository();
    repoRepo.seed(makeRepoRow({ id: mkRepoId(1), monitored: false }));
    repoRepo.seedMonitoredCount(1);
    const service  = makeService({ repoRepo, plan: 'free' });

    const err = await service.updateRepository(mkRepoId(1), mkWsId(1), mkUid(1), { monitored: true })
      .catch(e => e) as AppError;

    expect(err.details['limit']).toBe(1);
    expect(err.details['current']).toBe(1);
    expect(err.details['upgrade_to']).toBe('starter');
  });

  it('disables monitoring and sets unmonitored_at', async () => {
    const repoRepo = new FakeRepoRepository();
    repoRepo.seed(makeRepoRow({ id: mkRepoId(1), monitored: true }));
    const service  = makeService({ repoRepo });

    const result = await service.updateRepository(mkRepoId(1), mkWsId(1), mkUid(1), { monitored: false });
    expect(result.monitored).toBe(false);
    expect(result.unmonitored_at).toBeTruthy();
  });

  it('writes a repository.monitored audit event', async () => {
    const repoRepo = new FakeRepoRepository();
    repoRepo.seed(makeRepoRow({ id: mkRepoId(1), monitored: false }));
    const audit    = new FakeAuditRepository();
    const service  = makeService({ repoRepo, auditRepo: audit });

    await service.updateRepository(mkRepoId(1), mkWsId(1), mkUid(1), { monitored: true });
    expect(audit.log.find((e: any) => e.actionType === 'repository.monitored')).toBeDefined();
  });

  it('throws REPOSITORY_NOT_FOUND for unknown repository', async () => {
    const service = makeService();
    await expect(
      service.updateRepository(mkRepoId(99), mkWsId(1), mkUid(1), { monitored: true }),
    ).rejects.toMatchObject({ code: 'REPOSITORY_NOT_FOUND' });
  });
});

// ---------------------------------------------------------------------------
// Bulk monitor
// ---------------------------------------------------------------------------

describe('RepositoriesService.bulkMonitor()', () => {
  it('returns ok=true for each successfully updated repo', async () => {
    const repoRepo = new FakeRepoRepository();
    repoRepo.seed(makeRepoRow({ id: mkRepoId(1), monitored: false }));
    repoRepo.seed(makeRepoRow({ id: mkRepoId(2), workspace_id: mkWsId(1), integration_id: mkIntId(1), external_id: '456', name: 'acme/web', monitored: false }));
    const service  = makeService({ repoRepo, plan: 'growth' });

    const result = await service.bulkMonitor(mkWsId(1), mkUid(1), {
      repository_ids: [mkRepoId(1) as string, mkRepoId(2) as string],
      monitored: true,
    });

    expect(result.results.every(r => r.ok)).toBe(true);
  });

  it('throws PLAN_LIMIT_REPOS immediately when entire batch would exceed limit', async () => {
    const repoRepo = new FakeRepoRepository();
    repoRepo.seed(makeRepoRow({ id: mkRepoId(1), monitored: false }));
    repoRepo.seed(makeRepoRow({ id: mkRepoId(2), workspace_id: mkWsId(1), integration_id: mkIntId(1), external_id: '456', name: 'acme/web', monitored: false }));
    repoRepo.seedMonitoredCount(0); // 0 currently monitored, limit is 1

    const service = makeService({ repoRepo, plan: 'free' });

    await expect(service.bulkMonitor(mkWsId(1), mkUid(1), {
      repository_ids: [mkRepoId(1) as string, mkRepoId(2) as string],
      monitored: true,
    })).rejects.toMatchObject({ code: 'PLAN_LIMIT_REPOS' });
  });

  it('returns ok=false per-repo for not-found repositories', async () => {
    const service = makeService({ plan: 'growth' });

    const result = await service.bulkMonitor(mkWsId(1), mkUid(1), {
      repository_ids: [mkRepoId(99) as string],
      monitored: true,
    });

    expect(result.results[0]?.ok).toBe(false);
    expect((result.results[0] as any).code).toBe('REPOSITORY_NOT_FOUND');
  });
});

// ---------------------------------------------------------------------------
// Bot accounts
// ---------------------------------------------------------------------------

describe('RepositoriesService bot accounts', () => {
  it('adds a bot account and returns it', async () => {
    const service = makeService();
    const result  = await service.addBotAccount(mkWsId(1), mkUid(1), {
      identifier: 'dependabot[bot]',
      note:       'GitHub Dependabot',
    });
    expect(result.identifier).toBe('dependabot[bot]');
    expect(result.note).toBe('GitHub Dependabot');
  });

  it('throws BOT_ACCOUNT_ALREADY_EXISTS for duplicate identifier', async () => {
    const service = makeService();
    await service.addBotAccount(mkWsId(1), mkUid(1), { identifier: 'bot@ci.com' });
    await expect(service.addBotAccount(mkWsId(1), mkUid(1), { identifier: 'bot@ci.com' }))
      .rejects.toMatchObject({ code: 'BOT_ACCOUNT_ALREADY_EXISTS' });
  });

  it('lists bot accounts alphabetically', async () => {
    const service = makeService();
    await service.addBotAccount(mkWsId(1), mkUid(1), { identifier: 'z-bot' });
    await service.addBotAccount(mkWsId(1), mkUid(1), { identifier: 'a-bot' });
    const items = await service.listBotAccounts(mkWsId(1));
    expect(items[0]?.identifier).toBe('a-bot');
    expect(items[1]?.identifier).toBe('z-bot');
  });

  it('removes a bot account and writes audit event', async () => {
    const botRepo = new FakeBotRepository();
    const botRow: BotAccountRow = {
      id: mkBotId(1), workspace_id: mkWsId(1), identifier: 'ci-bot',
      note: null, created_by: mkUid(1), created_at: new Date(),
    };
    (botRepo as any).store.set(mkBotId(1) as string, botRow);
    (botRepo as any).identifiers.add('ci-bot');

    const audit   = new FakeAuditRepository();
    const service = makeService({ botRepo, auditRepo: audit });

    await service.removeBotAccount(mkBotId(1), mkWsId(1), mkUid(1));

    const event = audit.log.find((e: any) => e.actionType === 'bot_account.removed');
    expect(event).toBeDefined();
    expect((event as any).priorState?.identifier).toBe('ci-bot');
  });

  it('throws BOT_ACCOUNT_NOT_FOUND for unknown ID', async () => {
    const service = makeService();
    await expect(service.removeBotAccount(mkBotId(99), mkWsId(1), mkUid(1)))
      .rejects.toMatchObject({ code: 'BOT_ACCOUNT_NOT_FOUND' });
  });
});

// ---------------------------------------------------------------------------
// Error code catalogue
// ---------------------------------------------------------------------------

describe('Error code catalogue — repository codes', () => {
  it('REPOSITORY_NOT_FOUND is 404',       () => expect(new AppError('REPOSITORY_NOT_FOUND').status).toBe(404));
  it('BOT_ACCOUNT_ALREADY_EXISTS is 409', () => expect(new AppError('BOT_ACCOUNT_ALREADY_EXISTS').status).toBe(409));
  it('BOT_ACCOUNT_NOT_FOUND is 404',      () => expect(new AppError('BOT_ACCOUNT_NOT_FOUND').status).toBe(404));
  it('PLAN_LIMIT_REPOS is 403',           () => expect(new AppError('PLAN_LIMIT_REPOS').status).toBe(403));
});
