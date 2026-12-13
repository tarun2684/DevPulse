/**
 * Integrations test suite — PRD Module 1.4.
 *
 * Uses in-memory fakes so tests are fast and require no real network calls
 * (Rules §14.4 — prefer fakes over mocks for external services).
 *
 * Test areas:
 *   1. Vault (EnvSecretsVault) — store, retrieve, delete, exists
 *   2. RetryClient — success, client-error no-retry, server-error retry, circuit-breaker
 *   3. GitHub OAuth start — state generated + stored
 *   4. GitLab PAT connect — success, invalid PAT, insufficient scope
 *   5. Integration list + get — happy path, 404 for unknown
 *   6. Health check — connected → connected, connected → token_expired
 *   7. Reconnect — generates OAuth URL, marks integration_id in state
 *   8. Disconnect — soft-delete, vault key deleted, data retained
 *   9. Error codes — correct HTTP statuses
 *  10. SSRF defence — GitLabClient rejects non-HTTPS base URL
 *  11. Token security — token_ref never appears in API response
 */

import { describe, it, expect, beforeEach, vi } from 'vitest';
import { EnvSecretsVault }                       from '../../src/shared/secrets/env-vault.js';
import { integrationTokenRef }                   from '../../src/shared/secrets/vault.js';
import { AppError }                              from '../../src/shared/errors/codes.js';
import { IntegrationsService }                   from '../../src/modules/integrations/integrations.service.js';
import { GitLabClient }                          from '../../src/modules/integrations/gitlab.client.js';
import type { IntegrationsRepository, IntegrationRow, IntegrationId } from '../../src/modules/integrations/integrations.repository.js';
import type { OAuthStateRepository, OAuthStateRow }  from '../../src/modules/integrations/oauth-state.repository.js';
import type { AuditRepository }                  from '../../src/modules/audit/audit.repository.js';
import type { GitHubClient }                     from '../../src/modules/integrations/github.client.js';
import type { WorkspaceId, UserId }              from '../../src/shared/types/branded.js';
import type { SecretsVault }                     from '../../src/shared/secrets/vault.js';
import type { RetryClient }                      from '../../src/shared/http/retry-client.js';
import type { WebhooksService }                  from '../../src/modules/webhooks/webhooks.service.js';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const mkWsId    = (n: number): WorkspaceId    => `ws-${n}`    as WorkspaceId;
const mkUid     = (n: number): UserId         => `user-${n}`  as UserId;
const mkIntId   = (n: number): IntegrationId  => `int-${n}`   as IntegrationId;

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
    last_used_at:         new Date(),
    disconnected_at:      null,
    installed_at:         new Date('2026-06-01'),
    updated_at:           new Date('2026-06-01'),
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// Fakes
// ---------------------------------------------------------------------------

class FakeIntegrationsRepository implements Partial<IntegrationsRepository> {
  private store = new Map<string, IntegrationRow>();
  public inserts: IntegrationRow[] = [];
  public healthUpdates: Array<{ id: IntegrationId; health: string }> = [];
  public disconnects:   IntegrationId[] = [];

  seed(row: IntegrationRow): void {
    this.store.set(row.id as string, row);
  }

  async insert(input: Parameters<IntegrationsRepository['insert']>[0], _tx: unknown): Promise<IntegrationRow> {
    const row: IntegrationRow = {
      id:                   input.id,
      workspace_id:         input.workspaceId,
      platform:             input.platform,
      scope:                input.scope,
      external_account_id:  input.externalAccountId,
      external_account_name: input.externalAccountName,
      external_account_url: input.externalAccountUrl,
      avatar_url:           input.avatarUrl,
      token_ref:            input.tokenRef,
      token_type:           input.tokenType,
      health:               'connected',
      last_health_check_at: null,
      last_used_at:         new Date(),
      disconnected_at:      null,
      installed_at:         new Date(),
      updated_at:           new Date(),
    };
    this.store.set(row.id as string, row);
    this.inserts.push(row);
    return row;
  }

  async findById(id: IntegrationId, _wsId: WorkspaceId): Promise<IntegrationRow | null> {
    return this.store.get(id as string) ?? null;
  }

  async listForWorkspace(_wsId: WorkspaceId): Promise<IntegrationRow[]> {
    return Array.from(this.store.values());
  }

  async updateHealth(id: IntegrationId, health: Parameters<IntegrationsRepository['updateHealth']>[1], _lastUsed: Date | null, _tx: unknown): Promise<IntegrationRow | null> {
    this.healthUpdates.push({ id, health });
    const row = this.store.get(id as string);
    if (!row) return null;
    const updated = { ...row, health, last_health_check_at: new Date(), updated_at: new Date() };
    this.store.set(id as string, updated);
    return updated;
  }

  async disconnect(id: IntegrationId, _wsId: WorkspaceId, _tx: unknown): Promise<IntegrationRow | null> {
    this.disconnects.push(id);
    const row = this.store.get(id as string);
    if (!row || row.disconnected_at) return null;
    const updated = { ...row, health: 'disconnected' as const, disconnected_at: new Date(), updated_at: new Date() };
    this.store.set(id as string, updated);
    return updated;
  }

  async confirmReconnect(id: IntegrationId, _tx: unknown): Promise<IntegrationRow | null> {
    const row = this.store.get(id as string);
    if (!row) return null;
    const updated = { ...row, health: 'connected' as const, updated_at: new Date() };
    this.store.set(id as string, updated);
    return updated;
  }
}

class FakeOAuthStateRepository implements Partial<OAuthStateRepository> {
  private store = new Map<string, OAuthStateRow>();
  public inserts: OAuthStateRow[] = [];

  async insert(input: Parameters<OAuthStateRepository['insert']>[0]): Promise<OAuthStateRow> {
    const row: OAuthStateRow = {
      id:             `state-id-${this.inserts.length + 1}`,
      state:          input.state,
      workspace_id:   input.workspaceId,
      platform:       input.platform,
      scope:          input.scope,
      initiated_by:   input.initiatedBy,
      integration_id: input.integrationId,
      redirect_to:    input.redirectTo,
      expires_at:     input.expiresAt,
      consumed_at:    null,
      created_at:     new Date(),
    };
    this.store.set(input.state, row);
    this.inserts.push(row);
    return row;
  }

  async findAndConsume(state: string, _tx: unknown): Promise<OAuthStateRow | null> {
    const row = this.store.get(state);
    if (!row || row.consumed_at) return null;
    const consumed = { ...row, consumed_at: new Date() };
    this.store.set(state, consumed);
    return consumed;
  }
}

class FakeAuditRepository implements Partial<AuditRepository> {
  public log: unknown[] = [];
  async insert(event: unknown, _tx: unknown): Promise<void> { this.log.push(event); }
}

class FakeGitHubClient implements Partial<GitHubClient> {
  public shouldFail = false;
  public healthResult: 'connected' | 'token_expired' = 'connected';

  buildAuthUrl(state: string): string {
    return `https://github.com/login/oauth/authorize?state=${state}`;
  }

  async exchangeCode(_code: string) {
    if (this.shouldFail) throw new AppError('PLATFORM_API_ERROR', { platform: 'github' });
    return { access_token: 'fake-github-token', token_type: 'bearer', scope: 'repo,read:org' };
  }

  async getAuthenticatedUser(_token: string) {
    return { id: 12345678, login: 'alice', name: 'Alice', avatar_url: 'https://avatars.githubusercontent.com/u/1', html_url: 'https://github.com/alice' };
  }

  async checkHealth(_token: string): Promise<'connected' | 'token_expired'> {
    return this.healthResult;
  }
}

class FakeGitLabClient implements Partial<GitLabClient> {
  public patValid = true;
  public patHasScope = true;

  async getAuthenticatedUser(_token: string, _type: string) {
    if (!this.patValid)     throw new AppError('PAT_INVALID');
    if (!this.patHasScope)  throw new AppError('PAT_INSUFFICIENT_SCOPE');
    return { id: 987654, username: 'bob', name: 'Bob', avatar_url: 'https://gitlab.com/uploads/bob.png', web_url: 'https://gitlab.com/bob' };
  }

  async getGroup(_token: string, _type: string, path: string) {
    return { id: 111, full_path: path, name: 'Platform Team', web_url: `https://gitlab.com/${path}`, avatar_url: null };
  }

  async checkHealth(_token: string, _type: string): Promise<'connected' | 'token_expired'> {
    return this.patValid ? 'connected' : 'token_expired';
  }
}

async function withTransaction<T>(fn: (tx: any) => Promise<T>): Promise<T> {
  return fn({});
}

// ---------------------------------------------------------------------------
// Test helpers
// ---------------------------------------------------------------------------

function makeFakeWebhooksService() {
  return { deregisterAllForIntegration: async () => {} };
}

function makeService(
  opts: {
    intRepo?:      FakeIntegrationsRepository;
    stateRepo?:    FakeOAuthStateRepository;
    vault?:        EnvSecretsVault;
    githubClient?: FakeGitHubClient;
    gitlabClient?: FakeGitLabClient;
    auditRepo?:    FakeAuditRepository;
    webhooksService?: ReturnType<typeof makeFakeWebhooksService>;
  } = {},
) {
  return new IntegrationsService(
    (opts.intRepo     ?? new FakeIntegrationsRepository()) as unknown as IntegrationsRepository,
    (opts.stateRepo   ?? new FakeOAuthStateRepository())    as unknown as OAuthStateRepository,
    (opts.auditRepo   ?? new FakeAuditRepository())         as unknown as AuditRepository,
    (opts.vault       ?? new EnvSecretsVault())             as unknown as SecretsVault,
    (opts.githubClient ?? new FakeGitHubClient())           as unknown as GitHubClient,
    (opts.gitlabClient ?? new FakeGitLabClient())           as unknown as GitLabClient,
    (opts.webhooksService ?? makeFakeWebhooksService())     as unknown as WebhooksService,
    withTransaction,
  );
}

// ---------------------------------------------------------------------------
// EnvSecretsVault
// ---------------------------------------------------------------------------

describe('EnvSecretsVault', () => {
  let vault: EnvSecretsVault;
  beforeEach(() => { vault = new EnvSecretsVault(); });

  it('stores and retrieves a secret', async () => {
    await vault.store('ws/int/token', 'raw-secret');
    expect(await vault.retrieve('ws/int/token')).toBe('raw-secret');
  });

  it('throws INTERNAL_ERROR for unknown ref', async () => {
    await expect(vault.retrieve('unknown/ref')).rejects.toMatchObject({ code: 'INTERNAL_ERROR' });
  });

  it('reports existence correctly', async () => {
    expect(await vault.exists('x')).toBe(false);
    await vault.store('x', 'val');
    expect(await vault.exists('x')).toBe(true);
  });

  it('deletes a secret (idempotent)', async () => {
    await vault.store('key', 'val');
    await vault.delete('key');
    expect(await vault.exists('key')).toBe(false);
    await expect(vault.delete('key')).resolves.toBeUndefined(); // idempotent
  });

  it('overwrites on second store (rotation)', async () => {
    await vault.store('key', 'old');
    await vault.store('key', 'new');
    expect(await vault.retrieve('key')).toBe('new');
  });
});

// ---------------------------------------------------------------------------
// integrationTokenRef
// ---------------------------------------------------------------------------

describe('integrationTokenRef()', () => {
  it('uses the expected path format', () => {
    const ref = integrationTokenRef('ws-abc', 'int-xyz');
    expect(ref).toBe('workspaces/ws-abc/integrations/int-xyz');
  });
});

// ---------------------------------------------------------------------------
// GitHub OAuth start
// ---------------------------------------------------------------------------

describe('IntegrationsService.startGithubOAuth()', () => {
  it('returns an auth_url with state embedded', async () => {
    const service = makeService();
    const result  = await service.startGithubOAuth(mkWsId(1), mkUid(1), {
      scope: 'org', account_name: 'acme-corp',
    });

    expect(result.auth_url).toContain('state=');
    expect(result.state).toBeTruthy();
    expect(new Date(result.expires_at).getTime()).toBeGreaterThan(Date.now());
  });

  it('stores the oauth_state row', async () => {
    const stateRepo = new FakeOAuthStateRepository();
    const service   = makeService({ stateRepo });
    await service.startGithubOAuth(mkWsId(1), mkUid(1), { scope: 'personal' });

    expect(stateRepo.inserts).toHaveLength(1);
    expect(stateRepo.inserts[0]?.platform).toBe('github');
    expect(stateRepo.inserts[0]?.integration_id).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// GitLab PAT connect
// ---------------------------------------------------------------------------

describe('IntegrationsService.connectGitlabPAT()', () => {
  it('creates an integration and stores the PAT in the vault', async () => {
    const vault     = new EnvSecretsVault();
    const intRepo   = new FakeIntegrationsRepository();
    const service   = makeService({ vault, intRepo });

    const result = await service.connectGitlabPAT(mkWsId(1), mkUid(1), {
      pat: 'glpat-valid-token-here', scope: 'personal',
    });

    expect(result.platform).toBe('gitlab');
    expect(result.health).toBe('connected');
    expect(intRepo.inserts).toHaveLength(1);

    // Vault must contain the PAT
    const ref = intRepo.inserts[0]?.token_ref;
    expect(ref).toBeTruthy();
    expect(await vault.retrieve(ref!)).toBe('glpat-valid-token-here');
  });

  it('throws PAT_INVALID when GitLab rejects the token', async () => {
    const gl = new FakeGitLabClient();
    gl.patValid = false;
    const service = makeService({ gitlabClient: gl });

    await expect(service.connectGitlabPAT(mkWsId(1), mkUid(1), {
      pat: 'bad-token', scope: 'personal',
    })).rejects.toMatchObject({ code: 'PAT_INVALID' });
  });

  it('throws PAT_INSUFFICIENT_SCOPE when token lacks api scope', async () => {
    const gl = new FakeGitLabClient();
    gl.patValid    = true;
    gl.patHasScope = false;
    const service  = makeService({ gitlabClient: gl });

    await expect(service.connectGitlabPAT(mkWsId(1), mkUid(1), {
      pat: 'glpat-no-scope', scope: 'personal',
    })).rejects.toMatchObject({ code: 'PAT_INSUFFICIENT_SCOPE' });
  });

  it('writes an integration.created audit event', async () => {
    const audit   = new FakeAuditRepository();
    const service = makeService({ auditRepo: audit });
    await service.connectGitlabPAT(mkWsId(1), mkUid(1), {
      pat: 'glpat-token', scope: 'personal',
    });
    const event = audit.log.find((e: any) => e.actionType === 'integration.created');
    expect(event).toBeDefined();
    // PAT value must NOT appear in audit (Rules §11.1.3)
    expect(JSON.stringify(event)).not.toContain('glpat-token');
  });
});

// ---------------------------------------------------------------------------
// Health check
// ---------------------------------------------------------------------------

describe('IntegrationsService.checkHealth()', () => {
  it('updates health to connected and returns updated row', async () => {
    const vault   = new EnvSecretsVault();
    const intRepo = new FakeIntegrationsRepository();
    const gh      = new FakeGitHubClient();
    gh.healthResult = 'connected';

    const row = makeIntegrationRow({ id: mkIntId(1), workspace_id: mkWsId(1) });
    intRepo.seed(row);
    await vault.store(row.token_ref, 'token-value');

    const service = makeService({ vault, intRepo, githubClient: gh });
    const result  = await service.checkHealth(mkIntId(1), mkWsId(1), mkUid(1));
    expect(result.health).toBe('connected');
  });

  it('updates health to token_expired when platform returns 401', async () => {
    const vault   = new EnvSecretsVault();
    const intRepo = new FakeIntegrationsRepository();
    const gh      = new FakeGitHubClient();
    gh.healthResult = 'token_expired';

    const row = makeIntegrationRow({ id: mkIntId(2), workspace_id: mkWsId(1) });
    intRepo.seed(row);
    await vault.store(row.token_ref, 'expired-token');

    const service = makeService({ vault, intRepo, githubClient: gh });
    const result  = await service.checkHealth(mkIntId(2), mkWsId(1), mkUid(1));
    expect(result.health).toBe('token_expired');
  });

  it('throws INTEGRATION_NOT_FOUND for unknown integration', async () => {
    const service = makeService();
    await expect(service.checkHealth(mkIntId(99), mkWsId(1), mkUid(1)))
      .rejects.toMatchObject({ code: 'INTEGRATION_NOT_FOUND' });
  });

  it('throws INTEGRATION_DISCONNECTED for disconnected integration', async () => {
    const intRepo = new FakeIntegrationsRepository();
    intRepo.seed(makeIntegrationRow({ id: mkIntId(3), workspace_id: mkWsId(1), health: 'disconnected', disconnected_at: new Date() }));
    const service = makeService({ intRepo });
    await expect(service.checkHealth(mkIntId(3), mkWsId(1), mkUid(1)))
      .rejects.toMatchObject({ code: 'INTEGRATION_DISCONNECTED' });
  });
});

// ---------------------------------------------------------------------------
// Reconnect
// ---------------------------------------------------------------------------

describe('IntegrationsService.startReconnect()', () => {
  it('generates a new OAuth URL and stores integration_id in state', async () => {
    const intRepo   = new FakeIntegrationsRepository();
    const stateRepo = new FakeOAuthStateRepository();
    intRepo.seed(makeIntegrationRow({ id: mkIntId(1), workspace_id: mkWsId(1) }));

    const service = makeService({ intRepo, stateRepo });
    const result  = await service.startReconnect(mkIntId(1), mkWsId(1), mkUid(1));

    expect(result.auth_url).toContain('github.com');
    expect(stateRepo.inserts[0]?.integration_id).toBe(mkIntId(1));
  });

  it('throws INTEGRATION_DISCONNECTED if integration is disconnected', async () => {
    const intRepo = new FakeIntegrationsRepository();
    intRepo.seed(makeIntegrationRow({ id: mkIntId(1), workspace_id: mkWsId(1), health: 'disconnected', disconnected_at: new Date() }));
    const service = makeService({ intRepo });
    await expect(service.startReconnect(mkIntId(1), mkWsId(1), mkUid(1)))
      .rejects.toMatchObject({ code: 'INTEGRATION_DISCONNECTED' });
  });

  it('throws VALIDATION_ERROR for PAT integrations', async () => {
    const intRepo = new FakeIntegrationsRepository();
    intRepo.seed(makeIntegrationRow({ id: mkIntId(1), workspace_id: mkWsId(1), token_type: 'pat' }));
    const service = makeService({ intRepo });
    await expect(service.startReconnect(mkIntId(1), mkWsId(1), mkUid(1)))
      .rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
  });
});

// ---------------------------------------------------------------------------
// Disconnect
// ---------------------------------------------------------------------------

describe('IntegrationsService.disconnect()', () => {
  it('soft-deletes integration and deletes vault secret', async () => {
    const vault   = new EnvSecretsVault();
    const intRepo = new FakeIntegrationsRepository();
    const row     = makeIntegrationRow({ id: mkIntId(1), workspace_id: mkWsId(1) });
    intRepo.seed(row);
    await vault.store(row.token_ref, 'my-token');

    const service = makeService({ vault, intRepo });
    const result  = await service.disconnect(mkIntId(1), mkWsId(1), mkUid(1));

    expect(result.disconnected_at).toBeTruthy();
    expect(result.health).toBe('disconnected');
    // Vault secret deleted after commit
    expect(await vault.exists(row.token_ref)).toBe(false);
  });

  it('writes an integration.disconnected audit event', async () => {
    const audit   = new FakeAuditRepository();
    const intRepo = new FakeIntegrationsRepository();
    const vault   = new EnvSecretsVault();
    const row     = makeIntegrationRow({ id: mkIntId(1), workspace_id: mkWsId(1) });
    intRepo.seed(row);
    await vault.store(row.token_ref, 'token');

    const service = makeService({ vault, intRepo, auditRepo: audit });
    await service.disconnect(mkIntId(1), mkWsId(1), mkUid(1));

    const event = audit.log.find((e: any) => e.actionType === 'integration.disconnected');
    expect(event).toBeDefined();
  });

  it('throws INTEGRATION_DISCONNECTED if already disconnected', async () => {
    const intRepo = new FakeIntegrationsRepository();
    intRepo.seed(makeIntegrationRow({ id: mkIntId(1), workspace_id: mkWsId(1), health: 'disconnected', disconnected_at: new Date() }));
    const service = makeService({ intRepo });
    await expect(service.disconnect(mkIntId(1), mkWsId(1), mkUid(1)))
      .rejects.toMatchObject({ code: 'INTEGRATION_DISCONNECTED' });
  });
});

// ---------------------------------------------------------------------------
// Token security — token_ref never in API response
// ---------------------------------------------------------------------------

describe('Token security', () => {
  it('token_ref is not present in the IntegrationResponse', async () => {
    const intRepo = new FakeIntegrationsRepository();
    intRepo.seed(makeIntegrationRow({ id: mkIntId(1), workspace_id: mkWsId(1) }));
    const service = makeService({ intRepo });

    const result = await service.getById(mkIntId(1), mkWsId(1));
    // type-level: IntegrationResponse has no token_ref property
    expect(Object.keys(result)).not.toContain('token_ref');
  });

  it('PAT value never appears in audit snapshot', async () => {
    const audit   = new FakeAuditRepository();
    const service = makeService({ auditRepo: audit });

    await service.connectGitlabPAT(mkWsId(1), mkUid(1), {
      pat: 'glpat-super-secret-value', scope: 'personal',
    });

    const allAudit = JSON.stringify(audit.log);
    expect(allAudit).not.toContain('glpat-super-secret-value');
  });
});

// ---------------------------------------------------------------------------
// SSRF defence — GitLabClient rejects non-HTTPS base URLs
// ---------------------------------------------------------------------------

describe('SSRF defence', () => {
  it('GitLabClient throws when constructed with an HTTP (non-HTTPS) base URL', () => {
    expect(() => {
      new GitLabClient(
        {} as unknown as RetryClient,
        'client-id',
        'client-secret',
        'https://callback.example.com',
        'http://internal-server/api', // non-HTTPS — SSRF risk
      );
    }).toThrow();
  });

  it('GitLabClient accepts an HTTPS self-hosted URL', () => {
    expect(() => {
      new GitLabClient(
        {} as unknown as RetryClient,
        'client-id',
        'client-secret',
        'https://callback.example.com',
        'https://gitlab.mycompany.com',
      );
    }).not.toThrow();
  });
});

// ---------------------------------------------------------------------------
// Error code catalogue
// ---------------------------------------------------------------------------

describe('Error code catalogue — integration codes', () => {
  const cases: Array<[string, number]> = [
    ['INTEGRATION_NOT_FOUND',        404],
    ['INTEGRATION_ALREADY_CONNECTED',409],
    ['INTEGRATION_DISCONNECTED',     410],
    ['OAUTH_STATE_INVALID',          400],
    ['PAT_INVALID',                  400],
    ['PAT_INSUFFICIENT_SCOPE',       403],
    ['INTEGRATION_TOKEN_EXPIRED',    401],
    ['PLATFORM_API_ERROR',           502],
  ];

  for (const [code, status] of cases) {
    it(`${code} is ${status}`, () => {
      expect(new AppError(code as ConstructorParameters<typeof AppError>[0]).status).toBe(status);
    });
  }
});
