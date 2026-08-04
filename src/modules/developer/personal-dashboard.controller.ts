/**
 * personal-dashboard.controller.ts — Module 9.1 Developer Personal Dashboard.
 *
 * Route:  GET /api/v1/workspaces/:workspaceId/me/dashboard
 *
 * This is the developer's private view of their own activity.  The endpoint:
 *
 *   - NEVER accepts a membershipId query or path parameter.  Membership is
 *     always derived from req.user.id + :workspaceId (task spec / PRD §9).
 *   - Is accessible by any authenticated user who has an active membership
 *     in the workspace.  Role does not restrict access — a manager who is
 *     also a member can view their own personal data (task spec).
 *   - Returns 403 FEATURE_NOT_IN_PLAN on non-Growth workspaces (PRD §12.1).
 *   - Returns 404 MEMBERSHIP_NOT_FOUND when the caller is not a member.
 *
 * ConsentGuard: NOT invoked.  Developer accessing own data is inherently
 * authorised regardless of consent state (PRD §9, Rules §4, task spec:
 * "developer viewing own data is ALWAYS authorized regardless of their own
 * consent state").
 *
 * Audit log: NOT written.  Personal dashboard reads are not auditable events
 * under PRD §11.8 (audit log covers report views, consent changes, role
 * changes, integration events, setting changes — read-only personal views
 * are excluded from the audit log to avoid excessive noise).
 *
 * Rules §7.6  — controller validates input, invokes service, formats output.
 *               No business logic here.
 * Rules §8.1.5 — response projected through Zod to prevent over-sharing.
 * Rules §8.3.1 — every request validated with Zod at this boundary.
 * Rules §3.11  — no console.log.
 *
 * @example
 * // Request
 * GET /api/v1/workspaces/3fa85f64-5717-4562-b3fc-2c963f66afa6/me/dashboard?range=last_7_days
 * Cookie: devpulse_session=...
 *
 * // Response 200
 * {
 *   "range": "last_7_days",
 *   "range_from": "2026-06-25",
 *   "range_to": "2026-07-02",
 *   "summary_cards": { ... },
 *   "activity_heatmap": [ ... ],   // always 90 entries
 *   "daily_activity_chart": [ ... ],
 *   "pr_activity_summary": { ... },
 *   "commit_intent_breakdown": { ... },
 *   "most_active_project_id": "uuid-or-null",
 *   "busiest_day": "2026-06-30"
 * }
 */

import { z }                            from 'zod';
import { AppError, buildErrorEnvelope } from '../../shared/errors/codes.js';
import { toWorkspaceId }                from '../../shared/types/branded.js';
import {
  GetPersonalDashboardQuerySchema,
  PersonalDashboardResponseSchema,
} from './personal-dashboard.schemas.js';
import type { Request, Response }               from '../http/types.js';
import type { PersonalDashboardService }        from './personal-dashboard.service.js';

// ---------------------------------------------------------------------------
// Path param schema
// ---------------------------------------------------------------------------

const PathParamsSchema = z.object({
  workspaceId: z.string().uuid('workspaceId must be a valid UUID'),
});

// ---------------------------------------------------------------------------
// Controller
// ---------------------------------------------------------------------------

export class PersonalDashboardController {
  constructor(private readonly service: PersonalDashboardService) {}

  /**
   * GET /api/v1/workspaces/:workspaceId/me/dashboard
   *
   * @example
   * // Minimal request (range defaults to last_7_days)
   * GET /api/v1/workspaces/3fa85f64-5717-4562-b3fc-2c963f66afa6/me/dashboard
   *
   * @example
   * // Explicit range
   * GET /api/v1/workspaces/3fa85f64-5717-4562-b3fc-2c963f66afa6/me/dashboard?range=last_30_days
   */
  async getDashboard(req: Request, res: Response): Promise<void> {
    const correlationId = (req.headers['x-correlation-id'] as string | undefined) ?? 'unknown';

    // ── Validate path params ──────────────────────────────────────────────────
    const pathResult = PathParamsSchema.safeParse(req.params);
    if (!pathResult.success) {
      const err = new AppError('VALIDATION_ERROR', {
        fields: pathResult.error.flatten().fieldErrors,
      });
      res.status(err.status).json(buildErrorEnvelope(err, correlationId));
      return;
    }

    // ── Validate query params ─────────────────────────────────────────────────
    const queryResult = GetPersonalDashboardQuerySchema.safeParse(req.query);
    if (!queryResult.success) {
      const err = new AppError('VALIDATION_ERROR', {
        fields: queryResult.error.flatten().fieldErrors,
      });
      res.status(err.status).json(buildErrorEnvelope(err, correlationId));
      return;
    }

    // ── Require authenticated session ─────────────────────────────────────────
    // AuthGuard middleware populates req.user before this handler is reached.
    // We assert rather than checking to surface misconfigured middleware clearly.
    if (!req.user?.id) {
      const err = new AppError('UNAUTHENTICATED');
      res.status(err.status).json(buildErrorEnvelope(err, correlationId));
      return;
    }

    const workspaceId = toWorkspaceId(pathResult.data.workspaceId);
    const { range }   = queryResult.data;
    const userId      = req.user.id;

    try {
      const dashboard = await this.service.getDashboard(userId, workspaceId, range);

      // Project through Zod to guarantee no over-sharing (Rules §8.1.5).
      const parsed = PersonalDashboardResponseSchema.parse(dashboard);

      res.status(200).json(parsed);
    } catch (err) {
      if (err instanceof AppError) {
        res.status(err.status).json(buildErrorEnvelope(err, correlationId));
        return;
      }
      const internal = new AppError('INTERNAL_ERROR');
      res.status(internal.status).json(buildErrorEnvelope(internal, correlationId));
    }
  }
}
