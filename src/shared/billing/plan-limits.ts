/**
 * Plan limits, PlanResolver interface, and BillingPlanResolver implementation.
 *
 * This file is the single integration point between the billing module and all
 * feature modules that need plan-gated behaviour.  Feature modules import
 * PlanResolver (interface) and receive either BillingPlanResolver (production)
 * or StubPlanResolver (tests) via dependency injection.
 *
 * Rules §8.4.8: Plan-limit errors return structured codes with upgrade_to;
 *               never crash.
 */

import type { WorkspaceId }       from '../types/branded.js';
import type { BillingRepository } from '../../modules/billing/billing.repository.js';

// ---------------------------------------------------------------------------
// Plan type
// ---------------------------------------------------------------------------

export type Plan = 'free' | 'starter' | 'growth';

// ---------------------------------------------------------------------------
// Numeric limits (kept for backward-compat with invitation + repo services)
// ---------------------------------------------------------------------------

/**
 * Per-plan numeric limits for seat and repository enforcement.
 * -1 = unlimited.
 */
export interface PlanLimits {
  maxRepositories: number;
  maxDevelopers:   number;
}

const PLAN_LIMITS: Record<Plan, PlanLimits> = {
  free:    { maxRepositories: 1,  maxDevelopers: 3  },
  starter: { maxRepositories: -1, maxDevelopers: 10 },
  growth:  { maxRepositories: -1, maxDevelopers: 20 },
};

export function getPlanLimits(plan: Plan): PlanLimits {
  return PLAN_LIMITS[plan];
}

/** -1 = unlimited. Used at repo-select boundary (RepositoriesService). */
export function getRepoLimit(plan: Plan): number {
  return PLAN_LIMITS[plan].maxRepositories;
}

/** -1 = unlimited. Used at invitation-send boundary (InvitationsService). */
export function getDeveloperLimit(plan: Plan): number {
  return PLAN_LIMITS[plan].maxDevelopers;
}

/** Returns the next plan tier for upgrade prompts, or null at growth. */
export function nextTier(plan: Plan): Plan | null {
  if (plan === 'free')    return 'starter';
  if (plan === 'starter') return 'growth';
  return null;
}

// ---------------------------------------------------------------------------
// PlanResolver interface
// ---------------------------------------------------------------------------

/**
 * Resolves the active plan for a workspace.
 *
 * Inject BillingPlanResolver in production and StubPlanResolver in tests.
 * All plan-gated feature services accept this interface — no code changes are
 * needed when swapping implementations.
 */
export interface PlanResolver {
  resolvePlan(workspaceId: WorkspaceId): Promise<Plan>;
}

// ---------------------------------------------------------------------------
// BillingPlanResolver — production implementation
// ---------------------------------------------------------------------------

/**
 * Reads the workspace's subscription from workspace_billing via
 * BillingRepository.find().  Falls back to 'free' when no row exists
 * (new workspaces have a row inserted in the same tx as workspace creation,
 * but this guard handles the edge case).
 *
 * @example
 * const resolver = new BillingPlanResolver(billingRepo);
 * const plan = await resolver.resolvePlan(workspaceId);
 */
export class BillingPlanResolver implements PlanResolver {
  constructor(private readonly billingRepo: BillingRepository) {}

  async resolvePlan(workspaceId: WorkspaceId): Promise<Plan> {
    const sub = await this.billingRepo.find(workspaceId);
    return sub?.plan ?? 'free';
  }
}

// ---------------------------------------------------------------------------
// StubPlanResolver — used in development and injected in tests
// ---------------------------------------------------------------------------

/**
 * Returns a configurable fixed plan for all workspaces.
 * Default: 'growth' (unlimited) so development is unrestricted.
 * Tests inject `new StubPlanResolver('free')` to verify limit enforcement.
 *
 * @example
 * // In service constructor (dev/test)
 * const planResolver = new StubPlanResolver('growth');
 *
 * @example
 * // In tests that verify limit enforcement
 * const planResolver = new StubPlanResolver('free');
 */
export class StubPlanResolver implements PlanResolver {
  constructor(private readonly plan: Plan = 'growth') {}

  async resolvePlan(_workspaceId: WorkspaceId): Promise<Plan> {
    return this.plan;
  }
}
