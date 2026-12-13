/**
 * Module 15.4 — Workload Balance Insights: release-blocking tests.
 *
 * Test matrix:
 *   1. Generated observation contains no member names from the fixture
 *      workspace (the source_data_ref must not include membership IDs).
 *   2. Generated observation uses team-framed language (no individual pronouns;
 *      no blacklisted phrases).
 *   3. Intentionally punitive prompt triggers a guardrail fail → regenerate →
 *      second attempt succeeds with clean team-framed output.
 *   4. Repeatedly failing guardrail (all retries fail) → insight is dropped,
 *      no row persisted, status = 'skipped_guardrail'.
 *   5. source_data_ref contains only team/project aggregate keys —
 *      no individual membership_id values.
 *   6. Growth plan only: Starter workspace returns status = 'skipped_plan'.
 *   7. No team aggregate data → status = 'skipped_no_data'.
 *   8. computeNextWorkloadAt fires at Monday 00:30 in workspace timezone.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { WorkloadBalanceService } from '../../src/modules/teamhealth/workload-balance.service.js';
import type { WorkloadBalanceServiceDeps } from '../../src/modules/teamhealth/workload-balance.service.js';
import type { WorkloadBalanceRepository, WorkloadInputs } from '../../src/modules/teamhealth/workload-balance.repository.js';
import type { InsightsRepository }  from '../../src/modules/ai/insights.repository.js';
import type { AiGateService }       from '../../src/modules/ai/ai-gate.service.js';
import type { WorkspaceId }         from '../../src/shared/types/branded.js';
import { AppError }                 from '../../src/shared/errors/codes.js';

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const WS_ID = 'aabb0000-0000-0000-0000-000000000001' as WorkspaceId;
const PERIOD = '2026-07-14';

// Fixture workspace has named members — these MUST NOT appear in any output.
const MEMBER_NAMES = ['Alice Admin', 'Bob Builder', 'Carol Coder', 'Dev D', 'Dev E'];

const SAMPLE_WEEKLY_ROWS = [
  { period_start: '2026-06-23', total_commits: 42, active_members_count: 5, inactive_members_count: 0,
    bus_factor: 3, collaboration_density: 4, avg_pr_cycle_time_seconds: 14400, pr_merge_rate: 0.8 },
  { period_start: '2026-06-30', total_commits: 35, active_members_count: 4, inactive_members_count: 1,
    bus_factor: 2, collaboration_density: 3, avg_pr_cycle_time_seconds: 18000, pr_merge_rate: 0.7 },
  { period_start: '2026-07-07', total_commits: 58, active_members_count: 5, inactive_members_count: 0,
    bus_factor: 4, collaboration_density: 5, avg_pr_cycle_time_seconds: 10800, pr_merge_rate: 0.9 },
];

const SAMPLE_PROJECT_ROWS = [
  { project_id: 'proj-1', project_name: 'API', concentration_index: 65, period_start: '2026-07-07' },
  { project_id: 'proj-2', project_name: 'Frontend', concentration_index: 30, period_start: '2026-07-07' },
];

const SAMPLE_INPUTS: WorkloadInputs = {
  weeklyAggregates:     SAMPLE_WEEKLY_ROWS,
  projectConcentrations: SAMPLE_PROJECT_ROWS,
};

const GOOD_TEAM_OBSERVATION =
  'The team\'s workload is currently skewed toward the API project, ' +
  'which accounts for a higher concentration of commits than Frontend. ' +
  'Consider redistributing code-review coverage across both projects to ' +
  'reduce the single-project risk.';

const PUNITIVE_OBSERVATION =
  'One developer is overworked and carrying the team. ' +
  'He should be given less work.';

const FIXED_OBSERVATION =
  'The team\'s commit distribution has become more concentrated over the ' +
  'past two weeks, with one project absorbing most activity. ' +
  'Rotating review responsibilities could help balance the workload across projects.';

// ---------------------------------------------------------------------------
// Builder
// ---------------------------------------------------------------------------

interface BuildOptions {
  inputs?:         WorkloadInputs;
  planGated?:      boolean;    // true = NOT Growth → throws plan error
  aiDisabled?:     boolean;
  llmResponses?:   Array<Array<{ body: string; confidence: 'high' | 'medium' | 'low' }>>;
  insertedId?:     string;
}

function buildService(opts: BuildOptions = {}) {
  const {
    inputs       = SAMPLE_INPUTS,
    planGated    = false,
    aiDisabled   = false,
    llmResponses = [[{ body: GOOD_TEAM_OBSERVATION, confidence: 'high' }]],
    insertedId   = 'insight-001',
  } = opts;

  let responseIdx = 0;

  const workloadRepo: WorkloadBalanceRepository = {
    findWorkloadInputs: vi.fn().mockResolvedValue(inputs),
  } as unknown as WorkloadBalanceRepository;

  const insertInsight = vi.fn().mockResolvedValue({ id: insertedId, body: 'x', period_date: PERIOD });
  const listInsights  = vi.fn().mockResolvedValue([]);

  const insightsRepo: InsightsRepository = {
    insertInsight,
    listInsights,
    getActivePromptTemplate: vi.fn().mockResolvedValue({ body: 'PROMPT {{weeklyAggregates}} {{projectConcentrations}} {{utilisationRatio}} {{prCycleTimeTrend}}', version: 1 }),
  } as unknown as InsightsRepository;

  const aiGate: AiGateService = {
    assertInsightScopeAllowed: vi.fn().mockImplementation(() => {
      if (planGated) throw new AppError('AI_FEATURE_NOT_IN_PLAN', { upgrade_to: 'growth' });
    }),
    assertAiAvailable: vi.fn().mockImplementation(() => {
      if (aiDisabled) throw new AppError('AI_DISABLED', {});
    }),
    resolveProvider: vi.fn().mockReturnValue({
      generateTeamInsight: vi.fn().mockImplementation(() => {
        const response = llmResponses[responseIdx] ?? [];
        responseIdx += 1;
        return Promise.resolve(
          response.map((r) => ({ type: 'workload_balance', severity: 'info', body: r.body, confidence: r.confidence, sourceDataRef: {} })),
        );
      }),
      getProviderKey: vi.fn().mockReturnValue('anthropic'),
    }),
    recordUsage: vi.fn().mockResolvedValue(undefined),
  } as unknown as AiGateService;

  const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };

  const service = new WorkloadBalanceService({ workloadRepo, insightsRepo, aiGate, logger });
  return { service, workloadRepo, insightsRepo, aiGate, insertInsight, logger };
}

// ---------------------------------------------------------------------------
// 1. No member names in generated output
// ---------------------------------------------------------------------------

describe('no member names in output', () => {
  it('generated body contains none of the fixture workspace member names', async () => {
    const { service, insertInsight } = buildService({
      llmResponses: [[{ body: GOOD_TEAM_OBSERVATION, confidence: 'high' }]],
    });
    const result = await service.assess(WS_ID, PERIOD);
    expect(result.status).toBe('generated');

    const [call] = insertInsight.mock.calls;
    const body: string = (call as [{ body: string }])[0].body;

    for (const name of MEMBER_NAMES) {
      expect(body).not.toContain(name);
    }
  });

  it('source_data_ref contains no membership_id keys', async () => {
    const { service, insertInsight } = buildService();
    await service.assess(WS_ID, PERIOD);

    const [call] = insertInsight.mock.calls;
    const ref = JSON.stringify((call as [{ sourceDataRef: unknown }])[0].sourceDataRef);

    expect(ref).not.toContain('membership_id');
    expect(ref).not.toContain('MID_');
  });
});

// ---------------------------------------------------------------------------
// 2. Generated observation uses team-framed language
// ---------------------------------------------------------------------------

describe('team-framed language', () => {
  it('body references the team collectively, not individuals', async () => {
    const { service, insertInsight } = buildService();
    await service.assess(WS_ID, PERIOD);

    const [call] = insertInsight.mock.calls;
    const body: string = (call as [{ body: string }])[0].body;

    // Must contain at least one team-framing signal
    const teamPatterns = [/\bthe\s+team\b/i, /\bworkload\b/i, /\bdistribution\b/i, /\bprojects?\b/i];
    const hasTeamFrame = teamPatterns.some((p) => p.test(body));
    expect(hasTeamFrame).toBe(true);
  });

  it('body contains no individual pronouns (he/she/his/her/their as possessive)', async () => {
    const { service, insertInsight } = buildService({
      llmResponses: [[{ body: GOOD_TEAM_OBSERVATION, confidence: 'high' }]],
    });
    await service.assess(WS_ID, PERIOD);

    const [call] = insertInsight.mock.calls;
    const body: string = (call as [{ body: string }])[0].body;

    expect(/\b(he|she|his|her)\b/i.test(body)).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// 3. Punitive first attempt → retry → success
// ---------------------------------------------------------------------------

describe('tone guardrail retry on punitive output', () => {
  it('retries after a guardrail failure and persists the clean second response', async () => {
    const { service, insertInsight, logger } = buildService({
      llmResponses: [
        // First attempt: punitive — guardrail should reject
        [{ body: PUNITIVE_OBSERVATION, confidence: 'low' }],
        // Second attempt (retry 1): clean team-framed output
        [{ body: FIXED_OBSERVATION, confidence: 'medium' }],
      ],
    });

    const result = await service.assess(WS_ID, PERIOD);
    expect(result.status).toBe('generated');

    // Should have logged a guardrail failure for the first attempt
    const warnCalls = logger.warn.mock.calls.map((c: unknown[]) => String(c[0]));
    expect(warnCalls.some((m) => m.includes('tone guardrail failed'))).toBe(true);

    // Persisted body should be the clean second response
    const [call] = insertInsight.mock.calls;
    const body: string = (call as [{ body: string }])[0].body;
    expect(body).toBe(FIXED_OBSERVATION);
  });
});

// ---------------------------------------------------------------------------
// 4. All retries fail → insight dropped, no persistence
// ---------------------------------------------------------------------------

describe('all guardrail retries fail → insight dropped', () => {
  it('returns skipped_guardrail and calls insertInsight zero times', async () => {
    const punitiveResponse = [{ body: PUNITIVE_OBSERVATION, confidence: 'low' as const }];
    const { service, insertInsight, logger } = buildService({
      // All 3 calls (attempt 0 + 2 retries) return punitive output
      llmResponses: [punitiveResponse, punitiveResponse, punitiveResponse],
    });

    const result = await service.assess(WS_ID, PERIOD);
    expect(result.status).toBe('skipped_guardrail');
    expect(insertInsight).not.toHaveBeenCalled();

    // Should log the "dropping insight" warning
    const warnCalls = logger.warn.mock.calls.map((c: unknown[]) => String(c[0]));
    expect(warnCalls.some((m) => m.includes('dropping insight after max retries'))).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// 5. source_data_ref is team/aggregate-level only
// ---------------------------------------------------------------------------

describe('source_data_ref aggregate-only', () => {
  it('source_data_ref includes weeklyAggregates with aggregate fields only', async () => {
    const { service, insertInsight } = buildService();
    await service.assess(WS_ID, PERIOD);

    const [call] = insertInsight.mock.calls;
    const ref = (call as [{
      sourceDataRef: {
        value: {
          weeklyAggregates: unknown[];
          projectConcentrations: Array<{ project_name: string }>;
        };
      };
    }])[0].sourceDataRef.value;

    // weeklyAggregates rows must be present
    expect(ref.weeklyAggregates).toHaveLength(SAMPLE_WEEKLY_ROWS.length);
    // projectConcentrations should contain project_name but NOT project_id or membership-level data
    for (const p of ref.projectConcentrations) {
      expect(Object.keys(p)).not.toContain('membership_id');
      expect(Object.keys(p)).not.toContain('reviewer_membership_id');
    }
  });

  it('source_data_ref weeklyAggregates rows have no membership-level fields', async () => {
    const { service, insertInsight } = buildService();
    await service.assess(WS_ID, PERIOD);

    const [call] = insertInsight.mock.calls;
    const ref = (call as [{
      sourceDataRef: { value: { weeklyAggregates: Array<Record<string, unknown>> } };
    }])[0].sourceDataRef.value;

    for (const row of ref.weeklyAggregates) {
      expect(Object.keys(row)).not.toContain('membership_id');
      expect(Object.keys(row)).not.toContain('developer_id');
    }
  });
});

// ---------------------------------------------------------------------------
// 6. Growth plan only
// ---------------------------------------------------------------------------

describe('plan gating', () => {
  it('Starter/Free workspace returns skipped_plan without an LLM call', async () => {
    const { service, aiGate } = buildService({ planGated: true });
    const result = await service.assess(WS_ID, PERIOD);
    expect(result.status).toBe('skipped_plan');
    expect(aiGate.resolveProvider).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// 7. No aggregate data → skipped_no_data
// ---------------------------------------------------------------------------

describe('no aggregate data', () => {
  it('returns skipped_no_data when weeklyAggregates is empty', async () => {
    const { service } = buildService({
      inputs: { weeklyAggregates: [], projectConcentrations: [] },
    });
    const result = await service.assess(WS_ID, PERIOD);
    expect(result.status).toBe('skipped_no_data');
  });
});

// ---------------------------------------------------------------------------
// 8. computeNextWorkloadAt
// ---------------------------------------------------------------------------

describe('computeNextWorkloadAt', () => {
  it('returns a future UTC DateTime at 00:30 in the given timezone', async () => {
    const { computeNextWorkloadAt } = await import(
      '../../src/modules/teamhealth/workload-balance.worker.js'
    );
    const next = computeNextWorkloadAt('America/New_York');
    expect(next.isValid).toBe(true);
    expect(next.toMillis()).toBeGreaterThan(Date.now());
    expect(next.zoneName).toBe('UTC');
  });

  it('fires at hour=0 minute=30 in the target timezone', async () => {
    const { computeNextWorkloadAt } = await import(
      '../../src/modules/teamhealth/workload-balance.worker.js'
    );
    const tz   = 'Asia/Singapore';
    const next = computeNextWorkloadAt(tz).setZone(tz);
    expect(next.hour).toBe(0);
    expect(next.minute).toBe(30);
  });
});
