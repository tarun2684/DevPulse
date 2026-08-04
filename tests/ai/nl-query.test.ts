/**
 * Manager NL Query test suite — PRD Module 4.7 (Rules §4.8, migration 0032).
 *
 * THE HIGHEST-RISK INDIVIDUAL-DATA SURFACE IN THE PRODUCT.
 *
 * Uses in-memory fakes (Rules §14.4 — prefer fakes over mocks).
 *
 * Test areas:
 *   1. Redaction — a query naming a non-consented developer never echoes
 *      their real name; consent_decisions records the redaction.
 *   2. Mixed consent — a consented developer is shown by name alongside a
 *      redacted one in the same response.
 *   3. Plan gating — Starter/Free workspaces are rejected with
 *      AI_FEATURE_NOT_IN_PLAN (upgrade_to: 'growth').
 *   4. Audit log — nl_query.submitted is written in the same transaction as
 *      the nl_query_history insert.
 */

import { describe, it, expect, beforeEach } from 'vitest';
import { AppError } from '../../src/shared/errors/codes.js';
import { NlQueryService } from '../../src/modules/ai/nl-query.service.js';
import { NlQueryRepository } from '../../src/modules/ai/nl-query.repository.js';
import { AiGateService } from '../../src/modules/ai/ai-gate.service.js';
import { ConsentGuard } from '../../src/modules/consent/consent.guard.js';
import { MockProvider } from '../../src/modules/ai/providers/mock.provider.js';
import { ProviderFactory } from '../../src/modules/ai/providers/provider-factory.js';
import type { AiSettingsRepository, WorkspaceAiSettingsRow, AiProviderUsageRow } from '../../src/modules/ai/ai-settings.repository.js';
import type { ConsentRepository, ConsentStateRow } from '../../src/modules/consent/consent.repository.js';
import type { AuditRepository, AuditEventInput } from '../../src/modules/audit/audit.repository.js';
import type { PlanResolver, Plan } from '../../src/shared/billing/plan-limits.js';
import type { SecretsVault } from '../../src/shared/secrets/vault.js';
import type { WorkspaceId, MembershipId, UserId, ConsentState } from '../../src/shared/types/branded.js';
import type { ContributorAggregateRow } from '../../src/modules/ai/nl-query.repository.js';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const mkWsId  = (n: number) => `ws-${n}` as WorkspaceId;
const mkMemId = (n: number) => `00000000-0000-0000-0000-00000000000${n}` as MembershipId;
const mkUserId = (n: number) => `user-${n}` as UserId;

function makeConsentRow(membershipId: MembershipId, overrides: Partial<ConsentStateRow> = {}): ConsentStateRow {
  return {
    membership_id: membershipId,
    state: 'not_invited' as ConsentState,
    metrics_consent: false,
    ai_narrative_consent: false,
    invited_at: null,
    accepted_at: null,
    consent_granted_at: null,
    paused_at: null,
    pre_pause_state: null,
    updated_at: new Date(),
    ...overrides,
  };
}

function makeSettingsRow(overrides: Partial<WorkspaceAiSettingsRow> = {}): WorkspaceAiSettingsRow {
  const now = new Date();
  return {
    workspace_id: mkWsId(1),
    ai_enabled: true,
    provider_key: 'mock',
    insight_frequency: 'daily',
    insight_sensitivity: 'standard',
    daily_cost_cap_usd_cents: '1000',
    created_at: now,
    updated_at: now,
    ...overrides,
  };
}

function makeContributorRow(membershipId: MembershipId, fullName: string, overrides: Partial<ContributorAggregateRow> = {}): ContributorAggregateRow {
  return {
    membership_id: membershipId,
    full_name: fullName,
    total_commits: 12,
    lines_added: 305,
    lines_removed: 90,
    prs_opened: 2,
    prs_merged: 1,
    active_days: 4,
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// Fakes
// ---------------------------------------------------------------------------

class FakeAiSettingsRepository implements Partial<AiSettingsRepository> {
  private settings = new Map<string, WorkspaceAiSettingsRow>();
  private usage = new Map<string, AiProviderUsageRow>();

  seedSettings(row: WorkspaceAiSettingsRow): void { this.settings.set(row.workspace_id as string, row); }

  async find(workspaceId: WorkspaceId): Promise<WorkspaceAiSettingsRow> {
    return this.settings.get(workspaceId as string) ?? makeSettingsRow({ workspace_id: workspaceId });
  }

  async findTodayUsage(workspaceId: WorkspaceId, providerKey: string): Promise<AiProviderUsageRow | null> {
    const today = new Date().toISOString().slice(0, 10);
    return this.usage.get(`${workspaceId}:${today}:${providerKey}`) ?? null;
  }

  async recordUsage(workspaceId: WorkspaceId, providerKey: string, estimatedCostUsdCents: number): Promise<AiProviderUsageRow> {
    const today = new Date().toISOString().slice(0, 10);
    const key = `${workspaceId}:${today}:${providerKey}`;
    const existing = this.usage.get(key);
    const row: AiProviderUsageRow = existing
      ? { ...existing, call_count: String(Number(existing.call_count) + 1), estimated_cost_usd_cents: String(Number(existing.estimated_cost_usd_cents) + estimatedCostUsdCents) }
      : { workspace_id: workspaceId, date: today, provider_key: providerKey, call_count: '1', estimated_cost_usd_cents: String(estimatedCostUsdCents) };
    this.usage.set(key, row);
    return row;
  }
}

class FakePlanResolver implements PlanResolver {
  constructor(private plan: Plan) {}
  async resolvePlan(): Promise<Plan> { return this.plan; }
}

class FakeSecretsVault implements SecretsVault {
  private secrets = new Map<string, string>();
  async store(ref: string, secret: string): Promise<void> { this.secrets.set(ref, secret); }
  async retrieve(ref: string): Promise<string> {
    const v = this.secrets.get(ref);
    if (v === undefined) throw new AppError('INTERNAL_ERROR', { reason: `missing secret ${ref}` });
    return v;
  }
  async delete(ref: string): Promise<void> { this.secrets.delete(ref); }
  async exists(ref: string): Promise<boolean> { return this.secrets.has(ref); }
}

class FakeConsentRepository implements Partial<ConsentRepository> {
  private states = new Map<string, ConsentStateRow>();
  seed(row: ConsentStateRow): void { this.states.set(row.membership_id as string, row); }
  async findByMembershipId(membershipId: MembershipId): Promise<ConsentStateRow | null> {
    return this.states.get(membershipId as string) ?? null;
  }
}

class FakeAuditRepository implements Partial<AuditRepository> {
  public log: AuditEventInput[] = [];
  async insert(event: AuditEventInput): Promise<void> { this.log.push(event); }
}

/** Stubs NlQueryRepository's query methods with in-memory data (Rules §14.4). */
class FakeNlQueryRepository extends NlQueryRepository {
  public insertedHistory: Array<{ id: string; consent_decisions: Record<string, { decision: string; handle: string | null }> }> = [];
  private nextId = 1;

  constructor(
    private readonly contributors: ContributorAggregateRow[] = [],
  ) {
    super({} as never);
  }

  override async findProjectByNameFragment() {
    return null;
  }

  override async fetchContributorAggregates() {
    return this.contributors;
  }

  override async fetchInactiveDevelopers() {
    return [];
  }

  override async fetchVelocityAggregates() {
    return [];
  }

  override async fetchCycleTimeAggregates() {
    return [];
  }

  override async insertHistory(
    input: Parameters<NlQueryRepository['insertHistory']>[0],
    auditRepo: AuditRepository,
    tx: never,
  ) {
    const id = `nl-query-${this.nextId++}`;
    const row = {
      id,
      workspace_id: input.workspaceId,
      manager_membership_id: input.managerMembershipId,
      query: input.query,
      intent: input.intent,
      response: input.response,
      consent_decisions: input.consentDecisions,
      confidence: input.response.confidence,
      created_at: new Date(),
    };
    this.insertedHistory.push(row);

    await auditRepo.insert({
      workspaceId: input.workspaceId,
      actorUserId: input.actorUserId,
      actionType: 'nl_query.submitted',
      targetType: 'nl_query_history',
      targetId: row.id,
      priorState: null,
      newState: null,
      metadata: {
        managerMembershipId: input.managerMembershipId,
        intent: input.intent,
        consentDecisions: input.consentDecisions,
      },
    }, tx);

    return row;
  }

  override async listHistoryForManager() {
    return [];
  }
}

async function withTx<T>(fn: (tx: unknown) => Promise<T>): Promise<T> { return fn({}); }

/** Builds a full NlQueryService with sensible defaults. */
function makeService(opts: {
  plan?: Plan;
  contributors?: ContributorAggregateRow[];
  consentRows?: ConsentStateRow[];
} = {}) {
  const settingsRepo = new FakeAiSettingsRepository();
  settingsRepo.seedSettings(makeSettingsRow({ provider_key: 'mock' }));

  const vault = new FakeSecretsVault();
  const providerFactory = new ProviderFactory(vault, { anthropicModelId: 'claude-haiku-4-5-20251001' });

  const aiGate = new AiGateService(
    settingsRepo as unknown as AiSettingsRepository,
    providerFactory,
    new FakePlanResolver(opts.plan ?? 'growth'),
    withTx,
  );

  const consentRepo = new FakeConsentRepository();
  for (const row of opts.consentRows ?? []) consentRepo.seed(row);
  const consentGuard = new ConsentGuard(consentRepo as unknown as ConsentRepository);

  const auditRepo = new FakeAuditRepository();
  const nlQueryRepo = new FakeNlQueryRepository(opts.contributors ?? []);

  const service = new NlQueryService({
    aiGate,
    nlQueryRepo: nlQueryRepo as unknown as NlQueryRepository,
    consentGuard,
    auditRepo: auditRepo as unknown as AuditRepository,
    withTx,
  });

  return { service, nlQueryRepo, auditRepo };
}

const wsId = mkWsId(1);
const managerMembershipId = mkMemId(1);
const managerUserId = mkUserId(1);

function managerViewer() {
  return {
    membershipId: managerMembershipId,
    userId: managerUserId as unknown as string,
    role: 'manager' as const,
    workspaceId: wsId,
  };
}

// ---------------------------------------------------------------------------
// 1. Redaction of a non-consented developer named in the query
// ---------------------------------------------------------------------------

describe('NL query — redaction of non-consented developers (Rules §4.8.2/§4.8.4)', () => {
  it('a query naming a non-consented developer is answered with an anonymous handle, never the real name', async () => {
    const alexMemId = mkMemId(2);

    const { service, nlQueryRepo } = makeService({
      plan: 'growth',
      contributors: [makeContributorRow(alexMemId, 'Alex Chen', { total_commits: 12, lines_added: 305, lines_removed: 90, prs_merged: 1 })],
      // not_invited -> assertCanView throws CONSENT_NOT_GRANTED -> 'blocked'
      consentRows: [],
    });

    const result = await service.submit({
      workspaceId: wsId,
      viewer: managerViewer(),
      actorUserId: managerUserId,
      query: 'How many commits did Alex Chen make this week?',
    });

    expect(result.intent).toBe('contributor');

    // The real name never appears anywhere in the response.
    expect(result.answer).not.toContain('Alex Chen');
    expect(JSON.stringify(result.dataPoints)).not.toContain('Alex Chen');

    // An anonymous handle is used instead.
    expect(result.answer).toMatch(/developer_[a-z]/);
    const developerField = result.dataPoints[0]?.['developer'];
    expect(developerField).toMatch(/^developer_[a-z]$/);

    // consent_decisions records the redaction.
    const decision = result.consent_decisions[alexMemId];
    expect(decision).toBeDefined();
    expect(decision!.decision).toBe('blocked');
    expect(decision!.handle).toMatch(/^developer_[a-z]$/);
    expect(decision!.handle).toBe(developerField);

    // Persisted history carries the same consent_decisions.
    expect(nlQueryRepo.insertedHistory).toHaveLength(1);
    expect(nlQueryRepo.insertedHistory[0]!.consent_decisions[alexMemId]).toEqual(decision);
  });

  it('paused developer is also redacted to an anonymous handle (decision=blocked)', async () => {
    const devMemId = mkMemId(3);

    const { service } = makeService({
      plan: 'growth',
      contributors: [makeContributorRow(devMemId, 'Priya Shah')],
      consentRows: [makeConsentRow(devMemId, { state: 'paused', metrics_consent: true, ai_narrative_consent: true })],
    });

    const result = await service.submit({
      workspaceId: wsId,
      viewer: managerViewer(),
      actorUserId: managerUserId,
      query: 'Who contributed the most this week?',
    });

    expect(result.answer).not.toContain('Priya Shah');
    expect(result.consent_decisions[devMemId]).toEqual({ decision: 'blocked', handle: expect.stringMatching(/^developer_[a-z]$/) });
  });

  it('individual_consent with ai_narrative_consent=false is redacted (decision=aggregate_only)', async () => {
    const devMemId = mkMemId(4);

    const { service } = makeService({
      plan: 'growth',
      contributors: [makeContributorRow(devMemId, 'Jordan Lee')],
      consentRows: [makeConsentRow(devMemId, { state: 'individual_consent', metrics_consent: true, ai_narrative_consent: false })],
    });

    const result = await service.submit({
      workspaceId: wsId,
      viewer: managerViewer(),
      actorUserId: managerUserId,
      query: 'Who contributed the most this week?',
    });

    expect(result.answer).not.toContain('Jordan Lee');
    const decision = result.consent_decisions[devMemId];
    expect(decision!.decision).toBe('aggregate_only');
    expect(decision!.handle).toMatch(/^developer_[a-z]$/);
  });
});

// ---------------------------------------------------------------------------
// 2. Mixed consent — one named, one redacted
// ---------------------------------------------------------------------------

describe('NL query — mixed consent in a single response', () => {
  it('shows the consented developer by name and redacts the non-consented one', async () => {
    const namedMemId = mkMemId(5);
    const redactedMemId = mkMemId(6);

    const { service } = makeService({
      plan: 'growth',
      contributors: [
        makeContributorRow(namedMemId, 'Priya Shah', { total_commits: 31 }),
        makeContributorRow(redactedMemId, 'Alex Chen', { total_commits: 42 }),
      ],
      consentRows: [
        makeConsentRow(namedMemId, { state: 'individual_consent', metrics_consent: true, ai_narrative_consent: true }),
        // redactedMemId: not_invited (no row)
      ],
    });

    const result = await service.submit({
      workspaceId: wsId,
      viewer: managerViewer(),
      actorUserId: managerUserId,
      query: 'Who contributed most to the payment module this month?',
    });

    expect(result.consent_decisions[namedMemId]).toEqual({ decision: 'full', handle: null });
    expect(result.consent_decisions[redactedMemId]).toEqual({ decision: 'blocked', handle: expect.stringMatching(/^developer_[a-z]$/) });

    const names = result.dataPoints.map((r) => r['developer']);
    expect(names).toContain('Priya Shah');
    expect(names).not.toContain('Alex Chen');
    expect(result.answer).not.toContain('Alex Chen');
  });
});

// ---------------------------------------------------------------------------
// 3. Plan gating — Growth-only
// ---------------------------------------------------------------------------

describe('NL query — Growth-plan gating', () => {
  it('rejects Starter-plan workspaces with AI_FEATURE_NOT_IN_PLAN (upgrade_to: growth)', async () => {
    const { service } = makeService({ plan: 'starter' });

    await expect(
      service.submit({
        workspaceId: wsId,
        viewer: managerViewer(),
        actorUserId: managerUserId,
        query: 'Who contributed most this week?',
      }),
    ).rejects.toMatchObject({
      code: 'AI_FEATURE_NOT_IN_PLAN',
      details: { scope: 'nl_query', upgrade_to: 'growth' },
    });
  });

  it('rejects Free-plan workspaces with AI_FEATURE_NOT_IN_PLAN (upgrade_to: growth)', async () => {
    const { service } = makeService({ plan: 'free' });

    await expect(
      service.submit({
        workspaceId: wsId,
        viewer: managerViewer(),
        actorUserId: managerUserId,
        query: 'Who contributed most this week?',
      }),
    ).rejects.toMatchObject({
      code: 'AI_FEATURE_NOT_IN_PLAN',
      details: { scope: 'nl_query', upgrade_to: 'growth' },
    });
  });
});

// ---------------------------------------------------------------------------
// 4. Audit log — same transaction as nl_query_history insert
// ---------------------------------------------------------------------------

describe('NL query — audit log (Rules §4.7.1)', () => {
  it('writes an nl_query.submitted audit event alongside the nl_query_history insert', async () => {
    const devMemId = mkMemId(7);

    const { service, nlQueryRepo, auditRepo } = makeService({
      plan: 'growth',
      contributors: [makeContributorRow(devMemId, 'Sam Doe')],
      consentRows: [makeConsentRow(devMemId, { state: 'individual_consent', metrics_consent: true, ai_narrative_consent: true })],
    });

    const result = await service.submit({
      workspaceId: wsId,
      viewer: managerViewer(),
      actorUserId: managerUserId,
      query: 'Who contributed most this week?',
    });

    expect(nlQueryRepo.insertedHistory).toHaveLength(1);
    expect(auditRepo.log).toHaveLength(1);
    expect(auditRepo.log[0]!.actionType).toBe('nl_query.submitted');
    expect(auditRepo.log[0]!.targetId).toBe(result.id);
    expect(auditRepo.log[0]!.actorUserId).toBe(managerUserId);
    expect((auditRepo.log[0]!.metadata as any).intent).toBe(result.intent);
  });
});

// ---------------------------------------------------------------------------
// 5. 'other' intent — no structured data, empty consent_decisions
// ---------------------------------------------------------------------------

describe('NL query — \'other\' intent', () => {
  it('a question with no recognizable intent returns empty data points and consent_decisions', async () => {
    const { service } = makeService({ plan: 'growth' });

    const result = await service.submit({
      workspaceId: wsId,
      viewer: managerViewer(),
      actorUserId: managerUserId,
      query: "What's the weather like today?",
    });

    expect(result.intent).toBe('other');
    expect(result.dataPoints).toEqual([]);
    expect(result.consent_decisions).toEqual({});
  });
});
