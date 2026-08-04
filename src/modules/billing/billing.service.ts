/**
 * BillingService — orchestrates subscription read operations for Module 12.1.
 *
 * Covers:
 *   1. getSubscription(workspaceId) — returns plan + status + capabilities
 *      for GET /workspaces/:id/subscription.
 *   2. listPlans() — returns the public plan capability map with pricing
 *      for GET /plans (no auth required).
 *
 * Module 12.4 (Stripe webhook processing) is out of scope for 12.1; the
 * BillingRepository.update() method and update_subscription.sql are wired
 * and ready for that phase.
 *
 * Rules:
 *   §7.7 — services orchestrate repositories; no SQL.
 *   §8.4.8 — FEATURE_NOT_IN_PLAN and plan-limit errors are graceful with upgrade_to.
 *   No ConsentGuard — subscription data is workspace-level configuration.
 */

import type { WorkspaceId }       from '../../shared/types/branded.js';
import type { BillingRepository } from './billing.repository.js';
import {
  PLAN_DEFINITIONS,
  getCapabilities,
}                                  from './plans.js';
import {
  serializeCapabilities,
  type SubscriptionResponse,
  type PlansResponse,
  type PlanDefinitionResponse,
}                                  from './billing.schemas.js';
import type { Plan }               from '../../shared/billing/plan-limits.js';

export class BillingService {
  constructor(private readonly billingRepo: BillingRepository) {}

  /**
   * Returns the subscription details for a workspace.
   * Falls back to a synthetic 'free' / 'active' response if no row exists
   * (should not happen in production — upsertFree is called at workspace creation).
   *
   * @example
   * const sub = await billingService.getSubscription(workspaceId);
   * // => { plan: 'growth', status: 'active', billingInterval: 'monthly', ... }
   */
  async getSubscription(workspaceId: WorkspaceId): Promise<SubscriptionResponse> {
    const row = await this.billingRepo.find(workspaceId);

    const plan:   Plan   = row?.plan   ?? 'free';
    const status         = row?.status ?? 'active';
    const billingInterval = row?.billing_interval ?? null;
    const trialEndsAt    = row?.trial_ends_at     ? row.trial_ends_at.toISOString()   : null;
    const currentPeriodEnd = row?.current_period_end
      ? row.current_period_end.toISOString()
      : null;

    return {
      workspaceId:      workspaceId as string,
      plan,
      status,
      billingInterval,
      trialEndsAt,
      currentPeriodEnd,
      capabilities:     serializeCapabilities(getCapabilities(plan)),
    };
  }

  /**
   * Returns the full public plan catalogue with pricing and capabilities.
   * Used by the pricing page — no auth required.
   *
   * @example
   * const { plans } = await billingService.listPlans();
   * // => [{ plan: 'free', ... }, { plan: 'starter', ... }, { plan: 'growth', ... }]
   */
  listPlans(): PlansResponse {
    const plans: PlanDefinitionResponse[] = (['free', 'starter', 'growth'] as Plan[]).map(
      (plan) => {
        const def = PLAN_DEFINITIONS[plan];
        return {
          plan,
          priceMonthlyUsdCents: def.priceMonthlyUsdCents,
          priceAnnualUsdCents:  def.priceAnnualUsdCents,
          capabilities:         serializeCapabilities(def.capabilities),
        };
      },
    );

    return { plans };
  }
}
