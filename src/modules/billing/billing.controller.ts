/**
 * BillingController — route handlers for Module 12.1 (PRD §12.1).
 *
 * Route map (all under /api/v1):
 *   GET  /workspaces/:workspaceId/subscription  getSubscription  (admin)
 *   GET  /plans                                 listPlans        (public — no auth)
 *
 * Access control:
 *   GET /subscription — Admin role (RbacGuard applied at route registration).
 *   GET /plans        — public, no authentication required.
 *
 * No ConsentGuard — billing data is workspace-level configuration, not
 * individual developer data.
 *
 * Rules §8.1.5 — never return data outside the OpenAPI response schema.
 * Rules §8.3.1 — every request validated with Zod at this boundary.
 * Rules §3.11  — no console.log.
 */

import { z }                            from 'zod';
import { AppError, buildErrorEnvelope } from '../../shared/errors/codes.js';
import type { Request, Response }       from 'express';
import type { BillingService }          from './billing.service.js';
import type { WorkspaceId }             from '../../shared/types/branded.js';
import { WorkspaceIdParamSchema }       from './billing.schemas.js';

// ---------------------------------------------------------------------------
// Path-param schemas (validated at controller boundary — Rules §8.3.2)
// ---------------------------------------------------------------------------

const WorkspaceParamSchema = WorkspaceIdParamSchema;

// ---------------------------------------------------------------------------
// Handler factory — returns bound handler functions
// ---------------------------------------------------------------------------

/**
 * Creates the billing controller handler functions.
 * Called once at application startup; the returned object is spread into the
 * route registration block.
 *
 * @example
 * const billing = createBillingController(billingService);
 * router.get('/workspaces/:workspaceId/subscription', rbacAdmin, billing.getSubscription);
 * router.get('/plans', billing.listPlans);
 */
export function createBillingController(service: BillingService) {
  // ── GET /workspaces/:workspaceId/subscription ─────────────────────────────

  /**
   * Returns the current subscription details for the workspace.
   * Includes the fully-expanded capabilities object from the plan map.
   *
   * @example Request:
   * GET /api/v1/workspaces/550e8400-e29b-41d4-a716-446655440000/subscription
   * Authorization: Bearer <admin-token>
   *
   * @example Response 200:
   * {
   *   "workspaceId": "550e8400-e29b-41d4-a716-446655440000",
   *   "plan": "growth",
   *   "status": "active",
   *   "billingInterval": "monthly",
   *   "trialEndsAt": null,
   *   "currentPeriodEnd": "2026-08-09T00:00:00.000Z",
   *   "capabilities": {
   *     "developers": 20,
   *     "repositories": "unlimited",
   *     "dailyReports": true,
   *     "weeklyDigest": "full",
   *     "aiInsights": "full",
   *     "forecasting": true,
   *     "anomalyDetection": "full",
   *     "developerPersonalView": true,
   *     "nlQuery": true,
   *     "pdfExport": true,
   *     "scheduledCsvExport": true,
   *     "skillProfile": true,
   *     "customMetricWeights": true
   *   }
   * }
   */
  async function getSubscription(req: Request, res: Response): Promise<void> {
    try {
      const { workspaceId } = WorkspaceParamSchema.parse(req.params);
      const result = await service.getSubscription(workspaceId as WorkspaceId);
      res.status(200).json(result);
    } catch (err) {
      if (err instanceof z.ZodError) {
        const ae = new AppError('VALIDATION_ERROR', { issues: err.issues });
        res.status(ae.status).json(buildErrorEnvelope(ae, (req as Request & { correlationId?: string }).correlationId ?? ''));
        return;
      }
      if (err instanceof AppError) {
        res.status(err.status).json(buildErrorEnvelope(err, (req as Request & { correlationId?: string }).correlationId ?? ''));
        return;
      }
      throw err;
    }
  }

  // ── GET /plans ────────────────────────────────────────────────────────────

  /**
   * Returns the public plan catalogue — no authentication required.
   * Used by the pricing page to render feature comparison.
   *
   * @example Request:
   * GET /api/v1/plans
   *
   * @example Response 200:
   * {
   *   "plans": [
   *     {
   *       "plan": "free",
   *       "priceMonthlyUsdCents": null,
   *       "priceAnnualUsdCents": null,
   *       "capabilities": {
   *         "developers": 3,
   *         "repositories": 1,
   *         "dailyReports": false,
   *         "weeklyDigest": "basic",
   *         "aiInsights": "none",
   *         "forecasting": false,
   *         "anomalyDetection": "none",
   *         "developerPersonalView": false,
   *         "nlQuery": false,
   *         "pdfExport": false,
   *         "scheduledCsvExport": false,
   *         "skillProfile": false,
   *         "customMetricWeights": false
   *       }
   *     },
   *     {
   *       "plan": "starter",
   *       "priceMonthlyUsdCents": 2900,
   *       "priceAnnualUsdCents": 29000,
   *       "capabilities": { ... }
   *     },
   *     {
   *       "plan": "growth",
   *       "priceMonthlyUsdCents": 5900,
   *       "priceAnnualUsdCents": 59000,
   *       "capabilities": { ... }
   *     }
   *   ]
   * }
   */
  function listPlans(_req: Request, res: Response): void {
    const result = service.listPlans();
    res.status(200).json(result);
  }

  return { getSubscription, listPlans };
}
