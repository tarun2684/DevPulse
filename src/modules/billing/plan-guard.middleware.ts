/**
 * PlanGuard middleware — Module 12.1 plan enforcement (PRD §12.3).
 *
 * Usage on route handlers:
 *
 *   router.post('/nl-query',
 *     requirePlanCapability(planGuard, 'nlQuery'),
 *     nlQueryController.create,
 *   );
 *
 *   // Tiered capability — require a specific tier value
 *   router.get('/insights/team',
 *     requirePlanCapability(planGuard, 'aiInsights', 'team_only'),
 *     insightsController.listTeam,
 *   );
 *
 * On capability miss:
 *   throws AppError { code: 'FEATURE_NOT_IN_PLAN', HTTP 403 }
 *   details: { requiredCapability, requiredTier, currentPlan, upgradeTo }
 *
 * NEVER crashes — Rules §8.4.8.
 *
 * Rules §7.6: middleware validates; no business logic.
 * Rules §3.6: options object, not positional booleans.
 */

import { AppError }          from '../../shared/errors/codes.js';
import type { WorkspaceId }  from '../../shared/types/branded.js';
import type { PlanResolver } from '../../shared/billing/plan-limits.js';
import {
  hasCapability,
  nextPlan,
  type PlanCapabilities,
} from './plans.js';
import type { Request, Response, NextFunction } from 'express';

// ---------------------------------------------------------------------------
// PlanGuard class
// ---------------------------------------------------------------------------

export interface PlanGuardOptions {
  /** Required capability key from PlanCapabilities. */
  capability: keyof PlanCapabilities;
  /**
   * Required tier value for tiered capabilities (aiInsights, weeklyDigest,
   * anomalyDetection).  For boolean capabilities, omit this field.
   *
   * @example
   * // Requires aiInsights to be exactly 'team_only'
   * { capability: 'aiInsights', requiredTier: 'team_only' }
   */
  requiredTier?: string;
}

/**
 * PlanGuard — stateless guard that reads the workspace plan and checks
 * whether a required capability is present.
 *
 * Inject a single PlanGuard instance per application; it is shared across
 * all routes.
 *
 * @example
 * const planGuard = new PlanGuard(billingPlanResolver);
 * // ...
 * router.post('/pdf-export', planGuard.middleware({ capability: 'pdfExport' }), handler);
 */
export class PlanGuard {
  constructor(private readonly planResolver: PlanResolver) {}

  /**
   * Returns Express middleware that enforces a plan capability gate.
   * Resolves the workspace plan, checks the capability, and calls next()
   * on success or throws FEATURE_NOT_IN_PLAN on failure.
   *
   * The workspace ID is read from `req.params.workspaceId` (standard convention
   * for all /api/v1/workspaces/:workspaceId/* routes).
   *
   * @example
   * router.get('/scheduled-export',
   *   planGuard.middleware({ capability: 'scheduledCsvExport' }),
   *   exportController.list,
   * );
   */
  middleware(opts: PlanGuardOptions) {
    return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
      try {
        const workspaceId = req.params['workspaceId'] as WorkspaceId | undefined;

        if (!workspaceId) {
          // Route does not have a workspaceId param — cannot resolve plan.
          // This is a programmer error: PlanGuard should only be used on routes
          // under /api/v1/workspaces/:workspaceId/.
          throw new AppError('INTERNAL_ERROR', {
            reason: 'PlanGuard used on route without workspaceId param',
          });
        }

        const plan    = await this.planResolver.resolvePlan(workspaceId);
        const allowed = hasCapability(plan, opts.capability, opts.requiredTier);

        if (!allowed) {
          throw new AppError('FEATURE_NOT_IN_PLAN', {
            requiredCapability: opts.capability,
            requiredTier:       opts.requiredTier ?? null,
            currentPlan:        plan,
            upgradeTo:          nextPlan(plan),
          });
        }

        next();
      } catch (err) {
        next(err);
      }
    };
  }
}

// ---------------------------------------------------------------------------
// Convenience factory function
// ---------------------------------------------------------------------------

/**
 * Convenience wrapper — builds PlanGuard middleware inline.
 *
 * @example
 * router.post('/nl-query',
 *   requirePlanCapability(planGuard, 'nlQuery'),
 *   handler,
 * );
 *
 * @example
 * // Tiered — require aiInsights to be exactly 'team_only'
 * router.get('/team-insights',
 *   requirePlanCapability(planGuard, 'aiInsights', 'team_only'),
 *   handler,
 * );
 */
export function requirePlanCapability(
  guard:       PlanGuard,
  capability:  keyof PlanCapabilities,
  requiredTier?: string,
) {
  return guard.middleware({ capability, requiredTier });
}
