/**
 * BillingService + BillingController — release-blocking test suite (Module 12.1).
 *
 * Tests:
 *   1. getSubscription: returns correct plan/status/billingInterval/capabilities.
 *   2. getSubscription: falls back to free/active when no row exists.
 *   3. listPlans: returns all three plans with pricing + capabilities.
 *   4. Capabilities object is correct per plan (spot-check key fields).
 *   5. FEATURE_NOT_IN_PLAN error details structure.
 *   6. Plan-gated endpoint receives 403 with correct code for ineligible plan.
 *   7. Plan-gated endpoint proceeds for eligible plan.
 *
 * MUST pass 100% before any release.
 *
 * Rules §14.4 — fakes, not mocks.
 * Rules §14.5 — no DB mocking; BillingRepository is faked via interface.
 */

import { describe, it, expect } from 'vitest';
import { AppError }             from '../../src/shared/errors/codes.js';
import { BillingService }       from '../../src/modules/billing/billing.service.js';
import { PlanGuard }            from '../../src/modules/billing/plan-guard.middleware.js';
import { StubPlanResolver }     from '../../src/shared/billing/plan-limits.js';
import type { BillingRepository, SubscriptionRow } from '../../src/modules/billing/billing.repository.js';
import type { WorkspaceId }     from '../../src/shared/types/branded.js';
import type { Request, Response, NextFunction } from 'express';

// ---------------------------------------------------------------------------
// Fake BillingRepository
// ---------------------------------------------------------------------------

const FAKE_WS = '00000000-0000-0000-0000-000000000001' as WorkspaceId;

function makeBillingRepo(row: SubscriptionRow | null): BillingRepository {
  return {
    find:        async (_workspaceId: WorkspaceId) => row,
    upsertFree:  async () => {},
    update:      async () => row,
  } as unknown as BillingRepository;
}

function makeGrowthRow(): SubscriptionRow {
  return {
    workspace_id:           FAKE_WS,
    plan:                   'growth',
    status:                 'active',
    billing_interval:       'monthly',
    stripe_customer_id:     'cus_test123',
    stripe_subscription_id: 'sub_test123',
    trial_ends_at:          null,
    trial_used:             false,
    current_period_start:   new Date('2026-07-09T00:00:00Z'),
    current_period_end:     new Date('2026-08-09T00:00:00Z'),
    grace_until:            null,
    canceled_at:            null,
    created_at:             new Date('2026-01-01T00:00:00Z'),
    updated_at:             new Date('2026-07-09T00:00:00Z'),
  };
}

// ---------------------------------------------------------------------------
// BillingService.getSubscription
// ---------------------------------------------------------------------------

describe('BillingService.getSubscription', () => {
  it('returns full subscription details for an active growth subscription', async () => {
    const svc = new BillingService(makeBillingRepo(makeGrowthRow()));
    const result = await svc.getSubscription(FAKE_WS);

    expect(result.workspaceId).toBe(FAKE_WS);
    expect(result.plan).toBe('growth');
    expect(result.status).toBe('active');
    expect(result.billingInterval).toBe('monthly');
    expect(result.trialEndsAt).toBeNull();
    expect(result.currentPeriodEnd).toBe('2026-08-09T00:00:00.000Z');
  });

  it('includes fully-expanded capabilities for growth plan', async () => {
    const svc = new BillingService(makeBillingRepo(makeGrowthRow()));
    const { capabilities } = await svc.getSubscription(FAKE_WS);

    expect(capabilities.developers).toBe(20);
    expect(capabilities.repositories).toBe('unlimited');
    expect(capabilities.dailyReports).toBe(true);
    expect(capabilities.weeklyDigest).toBe('full');
    expect(capabilities.aiInsights).toBe('full');
    expect(capabilities.forecasting).toBe(true);
    expect(capabilities.anomalyDetection).toBe('full');
    expect(capabilities.developerPersonalView).toBe(true);
    expect(capabilities.nlQuery).toBe(true);
    expect(capabilities.pdfExport).toBe(true);
    expect(capabilities.scheduledCsvExport).toBe(true);
    expect(capabilities.skillProfile).toBe(true);
    expect(capabilities.customMetricWeights).toBe(true);
  });

  it('falls back to free/active when no subscription row exists', async () => {
    const svc = new BillingService(makeBillingRepo(null));
    const result = await svc.getSubscription(FAKE_WS);

    expect(result.plan).toBe('free');
    expect(result.status).toBe('active');
    expect(result.billingInterval).toBeNull();
    expect(result.trialEndsAt).toBeNull();
    expect(result.currentPeriodEnd).toBeNull();
  });

  it('returns correct capabilities for free plan fallback', async () => {
    const svc = new BillingService(makeBillingRepo(null));
    const { capabilities } = await svc.getSubscription(FAKE_WS);

    expect(capabilities.developers).toBe(3);
    expect(capabilities.repositories).toBe(1);
    expect(capabilities.dailyReports).toBe(false);
    expect(capabilities.weeklyDigest).toBe('basic');
    expect(capabilities.aiInsights).toBe('none');
    expect(capabilities.forecasting).toBe(false);
    expect(capabilities.anomalyDetection).toBe('none');
    expect(capabilities.developerPersonalView).toBe(false);
    expect(capabilities.nlQuery).toBe(false);
    expect(capabilities.pdfExport).toBe(false);
    expect(capabilities.scheduledCsvExport).toBe(false);
    expect(capabilities.skillProfile).toBe(false);
    expect(capabilities.customMetricWeights).toBe(false);
  });

  it('returns trialing status and trialEndsAt for trial subscription', async () => {
    const trialRow: SubscriptionRow = {
      ...makeGrowthRow(),
      plan:        'growth',
      status:      'trialing',
      billing_interval: null,
      trial_ends_at: new Date('2026-07-23T00:00:00Z'),
      current_period_end: null,
    };
    const svc = new BillingService(makeBillingRepo(trialRow));
    const result = await svc.getSubscription(FAKE_WS);

    expect(result.status).toBe('trialing');
    expect(result.trialEndsAt).toBe('2026-07-23T00:00:00.000Z');
    expect(result.billingInterval).toBeNull();
    expect(result.currentPeriodEnd).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// BillingService.listPlans
// ---------------------------------------------------------------------------

describe('BillingService.listPlans', () => {
  // listPlans is stateless — no repo needed
  const svc = new BillingService(makeBillingRepo(null));

  it('returns exactly 3 plans in order: free, starter, growth', () => {
    const { plans } = svc.listPlans();
    expect(plans).toHaveLength(3);
    expect(plans[0]?.plan).toBe('free');
    expect(plans[1]?.plan).toBe('starter');
    expect(plans[2]?.plan).toBe('growth');
  });

  it('free plan has null prices', () => {
    const { plans } = svc.listPlans();
    const free = plans[0]!;
    expect(free.priceMonthlyUsdCents).toBeNull();
    expect(free.priceAnnualUsdCents).toBeNull();
  });

  it('starter plan has $29/month and $290/year pricing', () => {
    const { plans } = svc.listPlans();
    const starter = plans[1]!;
    expect(starter.priceMonthlyUsdCents).toBe(2900);
    expect(starter.priceAnnualUsdCents).toBe(29000);
  });

  it('growth plan has $59/month and $590/year pricing', () => {
    const { plans } = svc.listPlans();
    const growth = plans[2]!;
    expect(growth.priceMonthlyUsdCents).toBe(5900);
    expect(growth.priceAnnualUsdCents).toBe(59000);
  });

  it('starter plan has correct capabilities', () => {
    const { plans } = svc.listPlans();
    const starter = plans[1]!;
    expect(starter.capabilities.developers).toBe(10);
    expect(starter.capabilities.repositories).toBe('unlimited');
    expect(starter.capabilities.dailyReports).toBe(true);
    expect(starter.capabilities.weeklyDigest).toBe('full');
    expect(starter.capabilities.aiInsights).toBe('team_only');
    expect(starter.capabilities.forecasting).toBe(false);
    expect(starter.capabilities.anomalyDetection).toBe('basic');
    expect(starter.capabilities.developerPersonalView).toBe(false);
    expect(starter.capabilities.nlQuery).toBe(false);
    expect(starter.capabilities.pdfExport).toBe(false);
    expect(starter.capabilities.scheduledCsvExport).toBe(false);
    expect(starter.capabilities.skillProfile).toBe(false);
    expect(starter.capabilities.customMetricWeights).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Plan-gated endpoint simulation — eligible vs ineligible plan
// ---------------------------------------------------------------------------

describe('Plan-gated endpoint: FEATURE_NOT_IN_PLAN on ineligible plan', () => {
  /** Simulates a route guarded by PlanGuard.middleware({ capability: 'nlQuery' }). */
  async function simulateGatedRoute(plan: 'free' | 'starter' | 'growth'): Promise<AppError | null> {
    const guard = new PlanGuard(new StubPlanResolver(plan));
    const middleware = guard.middleware({ capability: 'nlQuery' });
    const req  = { params: { workspaceId: FAKE_WS } } as unknown as Request;
    const res  = {} as Response;
    let error: unknown = null;
    const next: NextFunction = (err?: unknown) => { error = err ?? null; };
    await middleware(req, res, next);
    return error as AppError | null;
  }

  it('free plan → FEATURE_NOT_IN_PLAN (403) with upgradeTo=starter', async () => {
    const err = await simulateGatedRoute('free');
    expect(err).toBeInstanceOf(AppError);
    expect((err as AppError).code).toBe('FEATURE_NOT_IN_PLAN');
    expect((err as AppError).status).toBe(403);
    expect((err as AppError).details).toMatchObject({
      requiredCapability: 'nlQuery',
      currentPlan:        'free',
      upgradeTo:          'starter',
    });
  });

  it('starter plan → FEATURE_NOT_IN_PLAN (403) with upgradeTo=growth', async () => {
    const err = await simulateGatedRoute('starter');
    expect(err).toBeInstanceOf(AppError);
    expect((err as AppError).code).toBe('FEATURE_NOT_IN_PLAN');
    expect((err as AppError).details).toMatchObject({
      currentPlan: 'starter',
      upgradeTo:   'growth',
    });
  });

  it('growth plan → proceeds normally (no error)', async () => {
    const err = await simulateGatedRoute('growth');
    expect(err).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// FEATURE_NOT_IN_PLAN error structure — details contract
// ---------------------------------------------------------------------------

describe('FEATURE_NOT_IN_PLAN error contract', () => {
  it('error has correct HTTP status 403', () => {
    const err = new AppError('FEATURE_NOT_IN_PLAN', {
      requiredCapability: 'pdfExport',
      currentPlan:        'free',
      upgradeTo:          'starter',
    });
    expect(err.status).toBe(403);
    expect(err.code).toBe('FEATURE_NOT_IN_PLAN');
  });

  it('error message is user-safe (no stack trace, no internal details)', () => {
    const err = new AppError('FEATURE_NOT_IN_PLAN', {});
    expect(err.message).toBe('This feature is not available on your current plan.');
  });
});
