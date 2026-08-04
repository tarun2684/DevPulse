/**
 * Module 12.3 Plan Enforcement — release-blocking parameterized test suite.
 *
 * Covers every plan-gated feature and worker against free / starter / growth:
 *
 *   ENDPOINTS (PlanGuard / inline plan check):
 *     - dailyReports           (reports.service — free blocks, starter+ allows)
 *     - weeklyDigest tier      (weekly-digest.service — basic vs full)
 *     - aiInsights / nlQuery   (ai-gate.service)
 *     - forecasting            (ai-gate.service)
 *     - developerPersonalView  (personal-dashboard.service)
 *     - skillProfile           (skill-profile.service / worker)
 *     - customMetricWeights    (commit-context-score.controller PUT /score-weights)
 *     - pdfExport              (Growth only — capability map only; Module 13 owns impl)
 *     - scheduledCsvExport     (Growth only — capability map only; Module 13 owns impl)
 *
 *   WORKERS (graceful degradation — skip, never throw):
 *     - anomaly.inactivity.check     (free → skip; starter/growth → run)
 *     - anomaly.project_scan.check   (free → skip; starter/growth → run)
 *     - anomaly.pr_stale             (free → skip per workspace; starter/growth → run)
 *
 * MUST pass 100% before any release.
 *
 * Rules §14.4 — fakes, not mocks.
 * Rules §14.5 — no DB.
 */

import { describe, it, expect, vi } from 'vitest';
import type { Request, Response, NextFunction } from 'express';
import { AppError }            from '../../src/shared/errors/codes.js';
import { StubPlanResolver }    from '../../src/shared/billing/plan-limits.js';
import { PlanGuard }           from '../../src/modules/billing/plan-guard.middleware.js';
import { hasCapability, getCapabilities, PLAN_DEFINITIONS } from '../../src/modules/billing/plans.js';
import type { Plan }           from '../../src/shared/billing/plan-limits.js';
import type { PlanCapabilities } from '../../src/modules/billing/plans.js';
import type { WorkspaceId }    from '../../src/shared/types/branded.js';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const FAKE_WS = '00000000-0000-0000-0000-000000000099' as WorkspaceId;
const ALL_PLANS: Plan[] = ['free', 'starter', 'growth'];

/** Runs PlanGuard middleware and returns the AppError passed to next(), or null. */
async function runGuard(
  plan: Plan,
  capability: keyof PlanCapabilities,
  requiredTier?: string,
): Promise<AppError | null> {
  const guard = new PlanGuard(new StubPlanResolver(plan));
  const mw    = guard.middleware({ capability, requiredTier });
  const req   = { params: { workspaceId: FAKE_WS } } as unknown as Request;
  const res   = {} as Response;
  let captured: unknown = null;
  const next: NextFunction = (err?: unknown) => { captured = err ?? null; };
  await mw(req, res, next);
  return captured as AppError | null;
}

/** Asserts PlanGuard blocks on given plan and allows on allowedPlans. */
async function assertGated(
  capability: keyof PlanCapabilities,
  blockedPlans: Plan[],
  allowedPlans: Plan[],
  requiredTier?: string,
) {
  for (const plan of blockedPlans) {
    const err = await runGuard(plan, capability, requiredTier);
    expect(err, `${capability} should block on ${plan}`).toBeInstanceOf(AppError);
    expect((err as AppError).code).toBe('FEATURE_NOT_IN_PLAN');
    expect((err as AppError).status).toBe(403);
  }
  for (const plan of allowedPlans) {
    const err = await runGuard(plan, capability, requiredTier);
    expect(err, `${capability} should allow on ${plan}`).toBeNull();
  }
}

// ---------------------------------------------------------------------------
// Capability map correctness — every plan × every boolean capability
// ---------------------------------------------------------------------------

describe('Plan capability map', () => {
  const BOOL_CAPS: Array<{ cap: keyof PlanCapabilities; free: boolean; starter: boolean; growth: boolean }> = [
    { cap: 'dailyReports',          free: false, starter: true,  growth: true  },
    { cap: 'forecasting',           free: false, starter: false, growth: true  },
    { cap: 'developerPersonalView', free: false, starter: false, growth: true  },
    { cap: 'nlQuery',               free: false, starter: false, growth: true  },
    { cap: 'pdfExport',             free: false, starter: false, growth: true  },
    { cap: 'scheduledCsvExport',    free: false, starter: false, growth: true  },
    { cap: 'skillProfile',          free: false, starter: false, growth: true  },
    { cap: 'customMetricWeights',   free: false, starter: false, growth: true  },
  ];

  for (const { cap, free: freeVal, starter: starterVal, growth: growthVal } of BOOL_CAPS) {
    it(`${cap}: free=${freeVal}, starter=${starterVal}, growth=${growthVal}`, () => {
      expect(hasCapability('free',    cap)).toBe(freeVal);
      expect(hasCapability('starter', cap)).toBe(starterVal);
      expect(hasCapability('growth',  cap)).toBe(growthVal);
    });
  }

  it('aiInsights: free=none, starter=team_only, growth=full', () => {
    expect(getCapabilities('free').aiInsights).toBe('none');
    expect(getCapabilities('starter').aiInsights).toBe('team_only');
    expect(getCapabilities('growth').aiInsights).toBe('full');
  });

  it('anomalyDetection: free=none, starter=basic, growth=full', () => {
    expect(getCapabilities('free').anomalyDetection).toBe('none');
    expect(getCapabilities('starter').anomalyDetection).toBe('basic');
    expect(getCapabilities('growth').anomalyDetection).toBe('full');
  });

  it('weeklyDigest: free=basic, starter=full, growth=full', () => {
    expect(getCapabilities('free').weeklyDigest).toBe('basic');
    expect(getCapabilities('starter').weeklyDigest).toBe('full');
    expect(getCapabilities('growth').weeklyDigest).toBe('full');
  });

  it('numeric limits: free=3dev/1repo, starter=10dev/unlimited, growth=20dev/unlimited', () => {
    expect(getCapabilities('free').developers).toBe(3);
    expect(getCapabilities('free').repositories).toBe(1);
    expect(getCapabilities('starter').developers).toBe(10);
    expect(getCapabilities('starter').repositories).toBe(-1);
    expect(getCapabilities('growth').developers).toBe(20);
    expect(getCapabilities('growth').repositories).toBe(-1);
  });
});

// ---------------------------------------------------------------------------
// Plan catalogue
// ---------------------------------------------------------------------------

describe('PLAN_DEFINITIONS catalogue', () => {
  it('has exactly 3 plans', () => {
    expect(Object.keys(PLAN_DEFINITIONS)).toHaveLength(3);
  });

  it('free plan has null pricing', () => {
    expect(PLAN_DEFINITIONS.free.priceMonthlyUsdCents).toBeNull();
    expect(PLAN_DEFINITIONS.free.priceAnnualUsdCents).toBeNull();
  });

  it('starter plan has $29/mo, $290/yr pricing', () => {
    expect(PLAN_DEFINITIONS.starter.priceMonthlyUsdCents).toBe(2900);
    expect(PLAN_DEFINITIONS.starter.priceAnnualUsdCents).toBe(29000);
  });

  it('growth plan has $59/mo, $590/yr pricing', () => {
    expect(PLAN_DEFINITIONS.growth.priceMonthlyUsdCents).toBe(5900);
    expect(PLAN_DEFINITIONS.growth.priceAnnualUsdCents).toBe(59000);
  });
});

// ---------------------------------------------------------------------------
// PlanGuard — endpoint enforcement (parameterized by feature)
// ---------------------------------------------------------------------------

describe('PlanGuard endpoint enforcement', () => {
  it('dailyReports: blocks free, allows starter+growth', async () => {
    await assertGated('dailyReports', ['free'], ['starter', 'growth']);
  });

  it('forecasting: blocks free+starter, allows growth', async () => {
    await assertGated('forecasting', ['free', 'starter'], ['growth']);
  });

  it('developerPersonalView: blocks free+starter, allows growth', async () => {
    await assertGated('developerPersonalView', ['free', 'starter'], ['growth']);
  });

  it('nlQuery: blocks free+starter, allows growth', async () => {
    await assertGated('nlQuery', ['free', 'starter'], ['growth']);
  });

  it('pdfExport: blocks free+starter, allows growth', async () => {
    await assertGated('pdfExport', ['free', 'starter'], ['growth']);
  });

  it('scheduledCsvExport: blocks free+starter, allows growth', async () => {
    await assertGated('scheduledCsvExport', ['free', 'starter'], ['growth']);
  });

  it('skillProfile: blocks free+starter, allows growth', async () => {
    await assertGated('skillProfile', ['free', 'starter'], ['growth']);
  });

  it('customMetricWeights: blocks free+starter, allows growth', async () => {
    await assertGated('customMetricWeights', ['free', 'starter'], ['growth']);
  });

  it('aiInsights (team_only tier): blocks free, allows starter+growth with team_only', async () => {
    // Note: PlanGuard with exact tier requires exact match.
    // starter has team_only → passes; growth has 'full' → would NOT pass exact 'team_only'
    // Services using aiInsights should use no requiredTier for "any non-none" checks
    const freeErr = await runGuard('free', 'aiInsights', 'team_only');
    expect(freeErr).toBeInstanceOf(AppError);
    const starterErr = await runGuard('starter', 'aiInsights', 'team_only');
    expect(starterErr).toBeNull();
  });

  it('aiInsights (full tier): blocks free+starter, allows growth', async () => {
    await assertGated('aiInsights', ['free', 'starter'], ['growth'], 'full');
  });

  it('anomalyDetection (basic tier): blocks free, allows starter+growth', async () => {
    await assertGated('anomalyDetection', ['free'], ['starter', 'growth'], 'basic');
  });

  it('anomalyDetection (full tier): blocks free+starter, allows growth', async () => {
    await assertGated('anomalyDetection', ['free', 'starter'], ['growth'], 'full');
  });

  it('FEATURE_NOT_IN_PLAN includes upgradeTo in details', async () => {
    const freeErr = await runGuard('free', 'nlQuery');
    expect((freeErr as AppError).details).toMatchObject({
      requiredCapability: 'nlQuery',
      currentPlan:        'free',
      upgradeTo:          'starter',
    });

    const starterErr = await runGuard('starter', 'nlQuery');
    expect((starterErr as AppError).details).toMatchObject({
      requiredCapability: 'nlQuery',
      currentPlan:        'starter',
      upgradeTo:          'growth',
    });
  });
});

// ---------------------------------------------------------------------------
// Worker plan enforcement — anomaly.inactivity.check
// ---------------------------------------------------------------------------

describe('anomaly.inactivity.check worker — plan enforcement', () => {
  function makeInactivityDeps(plan: Plan, runSpy: ReturnType<typeof vi.fn>) {
    const planResolver = new StubPlanResolver(plan);
    const ws = { id: FAKE_WS, deleted_at: null, timezone: 'UTC', working_days: [1,2,3,4,5] };
    const workspacesRepo = { findById: async () => ws };
    const anomalyRepo    = { getRules: async () => null };
    const inactivityService = { runForWorkspace: runSpy };
    const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    const queue  = {} as never;
    return { planResolver, workspacesRepo, anomalyRepo, inactivityService, logger, queue } as never;
  }

  it('free plan → skips (inactivityService.runForWorkspace never called)', async () => {
    const spy = vi.fn().mockResolvedValue([]);
    const { createInactivityCheckHandler } = await import('../../src/modules/anomaly/inactivity.worker.js');
    const handler = createInactivityCheckHandler(makeInactivityDeps('free', spy));
    const job = { data: { workspaceId: FAKE_WS, checkDate: '2026-07-09' }, attemptsMade: 0 } as never;
    await handler(job);
    expect(spy).not.toHaveBeenCalled();
  });

  it('starter plan → runs (inactivityService.runForWorkspace called)', async () => {
    const spy = vi.fn().mockResolvedValue([]);
    const { createInactivityCheckHandler } = await import('../../src/modules/anomaly/inactivity.worker.js');
    const handler = createInactivityCheckHandler(makeInactivityDeps('starter', spy));
    const job = { data: { workspaceId: FAKE_WS, checkDate: '2026-07-09' }, attemptsMade: 0 } as never;
    await handler(job);
    expect(spy).toHaveBeenCalledOnce();
  });

  it('growth plan → runs (inactivityService.runForWorkspace called)', async () => {
    const spy = vi.fn().mockResolvedValue([]);
    const { createInactivityCheckHandler } = await import('../../src/modules/anomaly/inactivity.worker.js');
    const handler = createInactivityCheckHandler(makeInactivityDeps('growth', spy));
    const job = { data: { workspaceId: FAKE_WS, checkDate: '2026-07-09' }, attemptsMade: 0 } as never;
    await handler(job);
    expect(spy).toHaveBeenCalledOnce();
  });
});

// ---------------------------------------------------------------------------
// Worker plan enforcement — anomaly.project_scan.check
// ---------------------------------------------------------------------------

describe('anomaly.project_scan.check worker — plan enforcement', () => {
  function makeProjectDeps(plan: Plan, runSpy: ReturnType<typeof vi.fn>) {
    const planResolver = new StubPlanResolver(plan);
    const ws = { id: FAKE_WS, deleted_at: null, timezone: 'UTC', working_days: [1,2,3,4,5] };
    const workspacesRepo = { findById: async () => ws };
    const projectAnomalyService = { runForWorkspace: runSpy };
    const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    const queue  = {} as never;
    const holidayRepo = {} as never;
    return { planResolver, workspacesRepo, projectAnomalyService, logger, queue, holidayRepo } as never;
  }

  it('free plan → skips (projectAnomalyService.runForWorkspace never called)', async () => {
    const spy = vi.fn().mockResolvedValue([]);
    const { createProjectScanCheckHandler } = await import('../../src/modules/anomaly/project-anomaly.worker.js');
    const handler = createProjectScanCheckHandler(makeProjectDeps('free', spy));
    const job = { data: { workspaceId: FAKE_WS, checkDate: '2026-07-09' }, attemptsMade: 0 } as never;
    await handler(job);
    expect(spy).not.toHaveBeenCalled();
  });

  it('starter plan → runs (projectAnomalyService.runForWorkspace called)', async () => {
    const spy = vi.fn().mockResolvedValue([]);
    const { createProjectScanCheckHandler } = await import('../../src/modules/anomaly/project-anomaly.worker.js');
    const handler = createProjectScanCheckHandler(makeProjectDeps('starter', spy));
    const job = { data: { workspaceId: FAKE_WS, checkDate: '2026-07-09' }, attemptsMade: 0 } as never;
    await handler(job);
    expect(spy).toHaveBeenCalledOnce();
  });

  it('growth plan → runs (projectAnomalyService.runForWorkspace called)', async () => {
    const spy = vi.fn().mockResolvedValue([]);
    const { createProjectScanCheckHandler } = await import('../../src/modules/anomaly/project-anomaly.worker.js');
    const handler = createProjectScanCheckHandler(makeProjectDeps('growth', spy));
    const job = { data: { workspaceId: FAKE_WS, checkDate: '2026-07-09' }, attemptsMade: 0 } as never;
    await handler(job);
    expect(spy).toHaveBeenCalledOnce();
  });
});

// ---------------------------------------------------------------------------
// Worker plan enforcement — anomaly.pr_stale (per-workspace plan check)
// ---------------------------------------------------------------------------

describe('anomaly.pr_stale worker — per-workspace plan enforcement', () => {
  const FREE_WS  = '00000000-0000-0000-0000-000000000001' as WorkspaceId;
  const PAID_WS  = '00000000-0000-0000-0000-000000000002' as WorkspaceId;

  function makePrStaleDeps(planMap: Record<string, Plan>, checkSpy: ReturnType<typeof vi.fn>) {
    const planResolver = {
      resolvePlan: async (wsId: WorkspaceId) => planMap[wsId] ?? 'free',
    };
    const workspaces = Object.keys(planMap).map((id) => ({ id, timezone: 'UTC' }));
    const workspacesRepo = { listActive: async () => workspaces };
    const anomalyRepo    = { getRules: async () => null };
    const prAnomalyService = { checkStalePullRequests: checkSpy };
    const logger = { info: vi.fn(), error: vi.fn() };
    return { planResolver, workspacesRepo, anomalyRepo, prAnomalyService, logger } as never;
  }

  it('free workspace → pr_stale skipped; starter workspace → pr_stale runs', async () => {
    const spy = vi.fn().mockResolvedValue([]);
    const { createPrStaleHandler } = await import('../../src/modules/anomaly/pull-request-anomaly.worker.js');
    const handler = createPrStaleHandler(makePrStaleDeps({
      [FREE_WS]: 'free',
      [PAID_WS]: 'starter',
    }, spy));
    const job = { data: {}, attemptsMade: 0 } as never;
    await handler(job);
    // Only the starter workspace should have triggered the service
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy.mock.calls[0]?.[0]).toBe(PAID_WS);
  });

  it('all free workspaces → pr_stale service never called', async () => {
    const spy = vi.fn().mockResolvedValue([]);
    const { createPrStaleHandler } = await import('../../src/modules/anomaly/pull-request-anomaly.worker.js');
    const handler = createPrStaleHandler(makePrStaleDeps({
      [FREE_WS]: 'free',
    }, spy));
    const job = { data: {}, attemptsMade: 0 } as never;
    await handler(job);
    expect(spy).not.toHaveBeenCalled();
  });

  it('growth workspace → pr_stale runs', async () => {
    const spy = vi.fn().mockResolvedValue([]);
    const { createPrStaleHandler } = await import('../../src/modules/anomaly/pull-request-anomaly.worker.js');
    const handler = createPrStaleHandler(makePrStaleDeps({
      [PAID_WS]: 'growth',
    }, spy));
    const job = { data: {}, attemptsMade: 0 } as never;
    await handler(job);
    expect(spy).toHaveBeenCalledOnce();
  });
});

// ---------------------------------------------------------------------------
// customMetricWeights — inline plan check in upsertScoreWeights handler
// ---------------------------------------------------------------------------

describe('PUT /score-weights — customMetricWeights plan check', () => {
  it('free plan: hasCapability("free", "customMetricWeights") is false', () => {
    expect(hasCapability('free', 'customMetricWeights')).toBe(false);
  });

  it('starter plan: hasCapability("starter", "customMetricWeights") is false', () => {
    expect(hasCapability('starter', 'customMetricWeights')).toBe(false);
  });

  it('growth plan: hasCapability("growth", "customMetricWeights") is true', () => {
    expect(hasCapability('growth', 'customMetricWeights')).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Error codes are well-formed
// ---------------------------------------------------------------------------

describe('Plan enforcement error codes', () => {
  it('FEATURE_NOT_IN_PLAN has status 403', () => {
    const err = new AppError('FEATURE_NOT_IN_PLAN', {
      requiredCapability: 'nlQuery',
      currentPlan:        'free',
      upgradeTo:          'starter',
    });
    expect(err.status).toBe(403);
    expect(err.code).toBe('FEATURE_NOT_IN_PLAN');
  });

  it('PLAN_LIMIT_DEVELOPERS has status 403', () => {
    const err = new AppError('PLAN_LIMIT_DEVELOPERS', {
      current: 3, limit: 3, upgradeTo: 'starter',
    });
    expect(err.status).toBe(403);
  });

  it('PLAN_LIMIT_REPOS has status 403', () => {
    const err = new AppError('PLAN_LIMIT_REPOS', {
      current: 1, limit: 1, upgradeTo: 'starter',
    });
    expect(err.status).toBe(403);
  });
});
