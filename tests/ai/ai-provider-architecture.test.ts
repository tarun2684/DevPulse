/**
 * AI Provider Architecture test suite — PRD Module 4.1.
 *
 * Uses in-memory fakes (Rules §14.4 — prefer fakes over mocks).
 *
 * Test areas:
 *   1. AiSettingsService.get() / update() — defaults, partial update, audit
 *   2. AiSettingsService.getUsage() — cost-cap alert threshold (80%)
 *   3. AiGateService.assertAiAvailable() — ai_enabled + cost cap
 *   4. AiGateService.assertInsightScopeAllowed() — plan-tier gating
 *   5. ProviderFactory + provider-swap smoke test — MockProvider implements
 *      the full LLMProvider contract identically to AnthropicProvider's shape
 *   6. Error code catalogue — AI_DISABLED / AI_FEATURE_NOT_IN_PLAN
 */

import { describe, it, expect, beforeEach } from 'vitest';
import { AppError } from '../../src/shared/errors/codes.js';
import { AiSettingsService } from '../../src/modules/ai/ai-settings.service.js';
import { AiGateService } from '../../src/modules/ai/ai-gate.service.js';
import { MockProvider } from '../../src/modules/ai/providers/mock.provider.js';
import { ProviderFactory } from '../../src/modules/ai/providers/provider-factory.js';
import type {
  AiSettingsRepository,
  WorkspaceAiSettingsRow,
  AiProviderUsageRow,
} from '../../src/modules/ai/ai-settings.repository.js';
import type { AuditRepository } from '../../src/modules/audit/audit.repository.js';
import type { SecretsVault } from '../../src/shared/secrets/vault.js';
import type { PlanResolver, Plan } from '../../src/shared/billing/plan-limits.js';
import type { WorkspaceId, UserId } from '../../src/shared/types/branded.js';
import type { LLMProvider } from '../../src/modules/ai/llm-provider.interface.js';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const mkWsId = (n: number) => `ws-${n}` as WorkspaceId;
const mkUid  = (n: number) => `user-${n}` as UserId;

function makeSettingsRow(overrides: Partial<WorkspaceAiSettingsRow> = {}): WorkspaceAiSettingsRow {
  const now = new Date();
  return {
    workspace_id: mkWsId(1),
    ai_enabled: true,
    provider_key: 'anthropic',
    insight_frequency: 'daily',
    insight_sensitivity: 'standard',
    daily_cost_cap_usd_cents: '1000',
    created_at: now,
    updated_at: now,
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// Fakes
// ---------------------------------------------------------------------------

class FakeAiSettingsRepository implements Partial<AiSettingsRepository> {
  private settings = new Map<string, WorkspaceAiSettingsRow>();
  private usage = new Map<string, AiProviderUsageRow>();

  seedSettings(row: WorkspaceAiSettingsRow): void {
    this.settings.set(row.workspace_id as string, row);
  }

  seedUsage(row: AiProviderUsageRow): void {
    this.usage.set(`${row.workspace_id}:${row.date}:${row.provider_key}`, row);
  }

  async find(workspaceId: WorkspaceId): Promise<WorkspaceAiSettingsRow> {
    const existing = this.settings.get(workspaceId as string);
    if (existing) return existing;
    return makeSettingsRow({ workspace_id: workspaceId });
  }

  async upsert(
    input: {
      workspaceId: WorkspaceId;
      aiEnabled: boolean;
      providerKey: string;
      insightFrequency: 'daily' | 'weekly' | 'both';
      insightSensitivity: 'conservative' | 'standard';
      dailyCostCapUsdCents: number;
    },
  ): Promise<WorkspaceAiSettingsRow> {
    const row = makeSettingsRow({
      workspace_id: input.workspaceId,
      ai_enabled: input.aiEnabled,
      provider_key: input.providerKey,
      insight_frequency: input.insightFrequency,
      insight_sensitivity: input.insightSensitivity,
      daily_cost_cap_usd_cents: String(input.dailyCostCapUsdCents),
    });
    this.settings.set(input.workspaceId as string, row);
    return row;
  }

  async findTodayUsage(workspaceId: WorkspaceId, providerKey: string): Promise<AiProviderUsageRow | null> {
    const today = new Date().toISOString().slice(0, 10);
    return this.usage.get(`${workspaceId}:${today}:${providerKey}`) ?? null;
  }

  async listUsage(workspaceId: WorkspaceId): Promise<AiProviderUsageRow[]> {
    return Array.from(this.usage.values()).filter((u) => u.workspace_id === workspaceId);
  }

  async recordUsage(
    workspaceId: WorkspaceId,
    providerKey: string,
    estimatedCostUsdCents: number,
  ): Promise<AiProviderUsageRow> {
    const today = new Date().toISOString().slice(0, 10);
    const key = `${workspaceId}:${today}:${providerKey}`;
    const existing = this.usage.get(key);
    const row: AiProviderUsageRow = existing
      ? {
          ...existing,
          call_count: String(Number(existing.call_count) + 1),
          estimated_cost_usd_cents: String(Number(existing.estimated_cost_usd_cents) + estimatedCostUsdCents),
        }
      : {
          workspace_id: workspaceId,
          date: today,
          provider_key: providerKey,
          call_count: '1',
          estimated_cost_usd_cents: String(estimatedCostUsdCents),
        };
    this.usage.set(key, row);
    return row;
  }
}

class FakeAuditRepository implements Partial<AuditRepository> {
  public log: unknown[] = [];
  async insert(event: unknown): Promise<void> { this.log.push(event); }
}

class FakeSecretsVault implements SecretsVault {
  private secrets = new Map<string, string>();
  seed(ref: string, value: string): void { this.secrets.set(ref, value); }
  async store(ref: string, secret: string): Promise<void> { this.secrets.set(ref, secret); }
  async retrieve(ref: string): Promise<string> {
    const v = this.secrets.get(ref);
    if (v === undefined) throw new AppError('INTERNAL_ERROR', { reason: `missing secret ${ref}` });
    return v;
  }
  async delete(ref: string): Promise<void> { this.secrets.delete(ref); }
  async exists(ref: string): Promise<boolean> { return this.secrets.has(ref); }
}

class FakePlanResolver implements PlanResolver {
  constructor(private readonly plan: Plan) {}
  async resolvePlan(): Promise<Plan> { return this.plan; }
}

async function withTx<T>(fn: (tx: any) => Promise<T>): Promise<T> { return fn({}); }

function makeSettingsService(
  settingsRepo: FakeAiSettingsRepository = new FakeAiSettingsRepository(),
  auditRepo: FakeAuditRepository = new FakeAuditRepository(),
) {
  return {
    service: new AiSettingsService(
      settingsRepo as unknown as AiSettingsRepository,
      auditRepo as unknown as AuditRepository,
      withTx,
    ),
    settingsRepo,
    auditRepo,
  };
}

function makeGateService(
  settingsRepo: FakeAiSettingsRepository = new FakeAiSettingsRepository(),
  plan: Plan = 'growth',
  vault: FakeSecretsVault = new FakeSecretsVault(),
) {
  const providerFactory = new ProviderFactory(vault, { anthropicModelId: 'claude-haiku-4-5-20251001' });
  return {
    gate: new AiGateService(
      settingsRepo as unknown as AiSettingsRepository,
      providerFactory,
      new FakePlanResolver(plan),
      withTx,
    ),
    settingsRepo,
    providerFactory,
  };
}

// ---------------------------------------------------------------------------
// 1. AiSettingsService.get() / update()
// ---------------------------------------------------------------------------

describe('AiSettingsService.get()', () => {
  it('returns defaults when no row exists', async () => {
    const { service } = makeSettingsService();
    const settings = await service.get(mkWsId(1));
    expect(settings.ai_enabled).toBe(true);
    expect(settings.provider_key).toBe('anthropic');
    expect(settings.insight_frequency).toBe('daily');
    expect(settings.insight_sensitivity).toBe('standard');
    expect(settings.daily_cost_cap_usd_cents).toBe(1000);
  });

  it('returns existing row', async () => {
    const { service, settingsRepo } = makeSettingsService();
    settingsRepo.seedSettings(makeSettingsRow({ ai_enabled: false, provider_key: 'mock' }));
    const settings = await service.get(mkWsId(1));
    expect(settings.ai_enabled).toBe(false);
    expect(settings.provider_key).toBe('mock');
  });
});

describe('AiSettingsService.update()', () => {
  it('applies a partial update and writes audit event', async () => {
    const { service, auditRepo } = makeSettingsService();
    const result = await service.update(mkWsId(1), mkUid(1), { ai_enabled: false });

    expect(result.ai_enabled).toBe(false);
    // unspecified fields keep defaults
    expect(result.provider_key).toBe('anthropic');

    const event = auditRepo.log.find((e: any) => e.actionType === 'ai_settings.updated') as any;
    expect(event).toBeDefined();
    expect(event.priorState.ai_enabled).toBe(true);
    expect(event.newState.ai_enabled).toBe(false);
  });

  it('switches provider_key (config-only provider swap)', async () => {
    const { service } = makeSettingsService();
    const result = await service.update(mkWsId(1), mkUid(1), { provider_key: 'mock' });
    expect(result.provider_key).toBe('mock');
  });

  it('updates daily_cost_cap_usd_cents and insight_frequency together', async () => {
    const { service } = makeSettingsService();
    const result = await service.update(mkWsId(1), mkUid(1), {
      daily_cost_cap_usd_cents: 2500,
      insight_frequency: 'weekly',
    });
    expect(result.daily_cost_cap_usd_cents).toBe(2500);
    expect(result.insight_frequency).toBe('weekly');
  });
});

// ---------------------------------------------------------------------------
// 2. AiSettingsService.getUsage()
// ---------------------------------------------------------------------------

describe('AiSettingsService.getUsage()', () => {
  it('reports cap_alert=false when usage is below 80% of cap', async () => {
    const { service, settingsRepo } = makeSettingsService();
    settingsRepo.seedSettings(makeSettingsRow({ daily_cost_cap_usd_cents: '1000' }));
    const today = new Date().toISOString().slice(0, 10);
    settingsRepo.seedUsage({
      workspace_id: mkWsId(1), date: today, provider_key: 'anthropic',
      call_count: '10', estimated_cost_usd_cents: '500',
    });

    const usage = await service.getUsage(mkWsId(1), today, today);
    expect(usage.today_cost_usd_cents).toBe(500);
    expect(usage.cap_alert).toBe(false);
  });

  it('reports cap_alert=true when usage reaches 80% of cap', async () => {
    const { service, settingsRepo } = makeSettingsService();
    settingsRepo.seedSettings(makeSettingsRow({ daily_cost_cap_usd_cents: '1000' }));
    const today = new Date().toISOString().slice(0, 10);
    settingsRepo.seedUsage({
      workspace_id: mkWsId(1), date: today, provider_key: 'anthropic',
      call_count: '100', estimated_cost_usd_cents: '800',
    });

    const usage = await service.getUsage(mkWsId(1), today, today);
    expect(usage.today_cost_usd_cents).toBe(800);
    expect(usage.cap_alert).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// 3. AiGateService.assertAiAvailable()
// ---------------------------------------------------------------------------

describe('AiGateService.assertAiAvailable()', () => {
  it('passes when ai_enabled=true and under cost cap', async () => {
    const { gate, settingsRepo } = makeGateService();
    settingsRepo.seedSettings(makeSettingsRow({ ai_enabled: true, daily_cost_cap_usd_cents: '1000' }));
    await expect(gate.assertAiAvailable(mkWsId(1))).resolves.toBeUndefined();
  });

  it('throws AI_DISABLED when ai_enabled=false', async () => {
    const { gate, settingsRepo } = makeGateService();
    settingsRepo.seedSettings(makeSettingsRow({ ai_enabled: false }));
    await expect(gate.assertAiAvailable(mkWsId(1)))
      .rejects.toMatchObject({ code: 'AI_DISABLED' });
  });

  it('throws AI_DISABLED when daily cost cap is reached', async () => {
    const { gate, settingsRepo } = makeGateService();
    settingsRepo.seedSettings(makeSettingsRow({ ai_enabled: true, daily_cost_cap_usd_cents: '1000' }));
    const today = new Date().toISOString().slice(0, 10);
    settingsRepo.seedUsage({
      workspace_id: mkWsId(1), date: today, provider_key: 'anthropic',
      call_count: '500', estimated_cost_usd_cents: '1000',
    });
    await expect(gate.assertAiAvailable(mkWsId(1)))
      .rejects.toMatchObject({ code: 'AI_DISABLED', details: { reason: 'daily_cost_cap_exceeded' } });
  });
});

// ---------------------------------------------------------------------------
// 4. AiGateService.assertInsightScopeAllowed()
// ---------------------------------------------------------------------------

describe('AiGateService.assertInsightScopeAllowed()', () => {
  it('allows team-scoped insights for Starter plan', async () => {
    const { gate } = makeGateService(new FakeAiSettingsRepository(), 'starter');
    await expect(gate.assertInsightScopeAllowed(mkWsId(1), 'team')).resolves.toBeUndefined();
  });

  it('blocks developer-scoped insights for Starter plan', async () => {
    const { gate } = makeGateService(new FakeAiSettingsRepository(), 'starter');
    await expect(gate.assertInsightScopeAllowed(mkWsId(1), 'developer'))
      .rejects.toMatchObject({ code: 'AI_FEATURE_NOT_IN_PLAN', details: { upgrade_to: 'growth' } });
  });

  it('blocks project-scoped insights for Free plan', async () => {
    const { gate } = makeGateService(new FakeAiSettingsRepository(), 'free');
    await expect(gate.assertInsightScopeAllowed(mkWsId(1), 'project'))
      .rejects.toMatchObject({ code: 'AI_FEATURE_NOT_IN_PLAN' });
  });

  it('allows all scopes for Growth plan', async () => {
    const { gate } = makeGateService(new FakeAiSettingsRepository(), 'growth');
    await expect(gate.assertInsightScopeAllowed(mkWsId(1), 'developer')).resolves.toBeUndefined();
    await expect(gate.assertInsightScopeAllowed(mkWsId(1), 'project')).resolves.toBeUndefined();
    await expect(gate.assertInsightScopeAllowed(mkWsId(1), 'team')).resolves.toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// 5. Provider-swap smoke test (Rules §9.4 CI requirement)
// ---------------------------------------------------------------------------

describe('Provider-swap smoke test', () => {
  it('resolves the mock provider when provider_key=mock (no vault entry needed)', async () => {
    const { gate, settingsRepo } = makeGateService();
    settingsRepo.seedSettings(makeSettingsRow({ provider_key: 'mock' }));

    const provider = await gate.resolveProvider(mkWsId(1));
    expect(provider.getProviderKey()).toBe('mock');
    expect(provider).toBeInstanceOf(MockProvider);
  });

  it('MockProvider implements every LLMProvider method and returns well-formed results', async () => {
    const provider: LLMProvider = new MockProvider();

    const classification = await provider.classifyCommit('feat: add new dashboard widget');
    expect(['feature', 'bugfix', 'refactor', 'test', 'docs', 'chore']).toContain(classification.tag);
    expect(classification.confidence).toBeGreaterThanOrEqual(0);
    expect(classification.confidence).toBeLessThanOrEqual(1);

    const quality = await provider.assessMessageQuality('feat: add new dashboard widget with full description');
    expect(quality.score).toBeGreaterThanOrEqual(0);
    expect(quality.score).toBeLessThanOrEqual(100);

    const devInsights = await provider.generateDeveloperInsight({
      workspaceId: 'ws-1' as WorkspaceId,
      developerLabel: 'Alex',
      dailyAggregates: [{
        date: '2026-06-12', commits: 5, linesAdded: 100, linesRemoved: 20, filesTouched: 4,
        prsOpened: 1, prsMerged: 1, prsReviewed: 0, avgMessageLength: 40,
        intentDistribution: { feature: 3, bugfix: 1, refactor: 0, test: 1, docs: 0, chore: 0 },
      }],
      commitContextScoreTrend: [{ date: '2026-06-12', score: 75, messageQuality: 82 }],
      lateNightWeekendStats: null,
      collaborationStats: null,
      inactivityFlag: null,
      recentInsightBodies: [],
      sensitivity: 'standard',
    }, 'irrelevant-prompt');
    expect(Array.isArray(devInsights)).toBe(true);
    for (const insight of devInsights) {
      expect(['recognition', 'flag', 'suggestion', 'anomaly']).toContain(insight.type);
      expect(['info', 'warning', 'critical']).toContain(insight.severity);
      expect(['high', 'medium', 'low']).toContain(insight.confidence);
    }

    const narrative = await provider.generateWeeklyNarrative({
      workspaceId: 'ws-1' as WorkspaceId,
      developerLabel: 'Alex',
      weekStart: '2026-06-08',
      weekEnd: '2026-06-14',
      weekly: {
        commits: 12, activeDays: 4, streakDays: 2, busiestDay: '2026-06-10',
        mostActiveProject: 'devpulse', prsOpened: 2, prsMerged: 1, prsReviewed: 0,
        intentDistribution: { feature: 6, bugfix: 3, refactor: 1, test: 2, docs: 0, chore: 0 },
      },
      previousWeek: null,
      detectedPatterns: [],
    }, 'irrelevant-prompt');
    expect(typeof narrative.narrative).toBe('string');
    expect(typeof narrative.suggestion).toBe('string');
    expect(['high', 'medium', 'low']).toContain(narrative.confidence);

    const dims = await provider.assessSkillDimensions({
      workspaceId: 'ws-1',
      developerLabel: 'Alex',
      intentDistribution: { feature: 6, bugfix: 3, refactor: 1, test: 2, docs: 0, chore: 0 },
      filePathHints: ['src/components/', 'src/api/'],
      prsAuthored: 5,
      prsReviewed: 2,
    }, 'irrelevant-prompt');
    expect(dims).toHaveLength(5);
    for (const dim of dims) {
      expect(dim.score).toBeGreaterThanOrEqual(0);
      expect(dim.score).toBeLessThanOrEqual(100);
    }

    const forecast = await provider.forecastProjectPace({
      workspaceId: 'ws-1' as WorkspaceId,
      projectId: 'project-1',
      projectName: 'devpulse',
      weeklyVelocity: [{ weekStart: '2026-06-01', commits: 20 }, { weekStart: '2026-06-08', commits: 15 }],
      weeklyPrFlow: [{ weekStart: '2026-06-01', opened: 5, merged: 4 }, { weekStart: '2026-06-08', opened: 3, merged: 3 }],
    }, 'irrelevant-prompt');
    expect(['pace', 'inactivity', 'pr_backlog']).toContain(forecast.kind);
    expect(['high', 'medium', 'low']).toContain(forecast.confidence);

    const nlAnswer = await provider.answerNLQuery({
      workspaceId: 'ws-1',
      query: 'Who merged the most PRs last week?',
      rows: [{ developer: 'developer_a', prs_merged: 4 }],
      redactedHandles: { developer_a: 'membership-123' },
    }, 'irrelevant-prompt');
    expect(typeof nlAnswer.answer).toBe('string');
    expect(Array.isArray(nlAnswer.dataPoints)).toBe(true);

    expect(typeof provider.getModelVersion()).toBe('string');
    expect(provider.getProviderKey()).toBe('mock');
  });

  it('ProviderFactory throws for unknown provider keys', async () => {
    const factory = new ProviderFactory(new FakeSecretsVault(), { anthropicModelId: 'claude-haiku-4-5-20251001' });
    await expect(factory.resolve('unknown')).rejects.toMatchObject({ code: 'INTERNAL_ERROR' });
  });

  it('ProviderFactory resolves anthropic via the secrets vault', async () => {
    const vault = new FakeSecretsVault();
    vault.seed('global/ai-providers/anthropic', 'sk-test-key');
    const factory = new ProviderFactory(vault, { anthropicModelId: 'claude-haiku-4-5-20251001' });
    const provider = await factory.resolve('anthropic');
    expect(provider.getProviderKey()).toBe('anthropic');
    expect(provider.getModelVersion()).toBe('claude-haiku-4-5-20251001');
  });
});

// ---------------------------------------------------------------------------
// 6. Error code catalogue
// ---------------------------------------------------------------------------

describe('Error code catalogue — AI codes', () => {
  it('AI_DISABLED is 422', () => expect(new AppError('AI_DISABLED').status).toBe(422));
  it('AI_FEATURE_NOT_IN_PLAN is 403', () => expect(new AppError('AI_FEATURE_NOT_IN_PLAN').status).toBe(403));
});
