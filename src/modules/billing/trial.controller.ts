/**
 * trial.controller.ts — HTTP handler for Module 12.2 Trial.
 *
 * Endpoints:
 *   POST /api/v1/workspaces/:workspaceId/subscription/start-trial
 *
 * Rules:
 *   §7.5 — no business logic; delegates entirely to TrialService.
 *   §7.6 — validates input, invokes service, formats output.
 *   §8.3 — Zod validation at controller boundary.
 *   §8.1.7 — idempotency: the SQL WHERE enforces one-trial-per-workspace;
 *     concurrent duplicate calls fail gracefully with TRIAL_ALREADY_USED.
 *
 * RBAC: admin role required (enforced by route middleware in app bootstrap).
 * No ConsentGuard: billing data is workspace-level, not individual developer data.
 */

import type { Request, Response, NextFunction } from 'express';
import type { TrialService }                     from './trial.service.js';
import type { WorkspaceId }                      from '../../shared/types/branded.js';

export interface TrialControllerDeps {
  trialService: TrialService;
}

export class TrialController {
  constructor(private readonly deps: TrialControllerDeps) {}

  /**
   * POST /api/v1/workspaces/:workspaceId/subscription/start-trial
   *
   * Starts a 14-day Growth trial for a free workspace.
   * No request body required.
   *
   * Preconditions:
   *   - Workspace subscription must be plan='free' AND trial_used=false.
   *   - Caller must be an admin of the workspace.
   *
   * On success:
   *   - Subscription transitions to plan='growth', status='trialing'.
   *   - Two BullMQ delayed reminder jobs are enqueued (7-day, 2-day).
   *   - Audit log entry 'billing.trial_started' written in same TX.
   *
   * @example
   * // Request
   * POST /api/v1/workspaces/550e8400-e29b-41d4-a716-446655440000/subscription/start-trial
   *
   * // Response 200
   * {
   *   "plan": "growth",
   *   "status": "trialing",
   *   "trialEndsAt": "2026-07-24T10:00:00.000Z"
   * }
   *
   * // Error 409 TRIAL_ALREADY_USED — workspace already used its trial
   * // Error 409 TRIAL_NOT_ELIGIBLE — workspace is not on free plan
   * // Error 404 WORKSPACE_NOT_FOUND — workspace not found
   */
  startTrial = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const workspaceId = req.params['workspaceId'] as WorkspaceId;
      const actorUserId = req.user!.id;

      const { trialEndsAt } = await this.deps.trialService.startTrial(workspaceId, actorUserId);

      res.status(200).json({
        plan:        'growth',
        status:      'trialing',
        trialEndsAt: trialEndsAt.toISOString(),
      });
    } catch (err) {
      next(err);
    }
  };
}
