/**
 * collab-graph.controller.ts — Module 15.2 Collaboration Graph endpoint.
 *
 * Route:
 *   GET /api/v1/teamhealth/collaboration-graph?workspaceId=&from=&to=
 *
 * RBAC: admin + manager + developer — PRD §15.2: "workspace-visible".
 *   All workspace members may view the collaboration graph.
 *   Enforced by route middleware (not here); controller checks workspace
 *   membership scope only.
 *
 * Plan gating: handled by CollabGraphService (not PlanGuard middleware)
 *   because the response shape differs by plan rather than being a hard gate.
 *   Free → CollabGraphDensityResponse; Starter/Growth → CollabGraphResponse.
 *
 * ConsentGuard: applied inside CollabGraphService per-developer; not called
 *   here (controller validates + invokes service + formats, Rules §7.6).
 *
 * Rules §8.1.5 — response serialized through CollabGraphAnyResponseSchema;
 *   no membership_ids or raw names escape the schema boundary.
 * Rules §8.3.1 — CollabGraphQuerySchema validates all request params.
 */

import { AppError, buildErrorEnvelope } from '../../shared/errors/codes.js';
import type { Request, Response }   from '../http/types.js';
import type { CollabGraphService }  from './collab-graph.service.js';
import type { WorkspaceId }         from '../../shared/types/branded.js';
import {
  CollabGraphQuerySchema,
  CollabGraphAnyResponseSchema,
} from './collab-graph.schemas.js';

export class CollabGraphController {
  constructor(private readonly collabService: CollabGraphService) {}

  /**
   * GET /api/v1/teamhealth/collaboration-graph
   *
   * Returns the directed PR-review relationship graph for the workspace in the
   * given date range.  The `from` and `to` dates are period_start values
   * (Monday YYYY-MM-DD); the endpoint aggregates across all weeks in the range.
   *
   * @example request — 4-week range
   * GET /api/v1/teamhealth/collaboration-graph
   *   ?workspaceId=00000000-0000-0000-0000-000000000001
   *   &from=2026-06-15&to=2026-07-06
   *
   * @example response — full graph (Starter/Growth)
   * HTTP 200
   * {
   *   "plan_limited": false,
   *   "nodes": [
   *     { "id": "c7f1a2b3-...", "label": "Priya Shah",
   *       "reviewCount": 12, "reviewedCount": 4, "isConsented": true },
   *     { "id": "d8e4f5c6-...", "label": "Developer B",
   *       "reviewCount": 6, "reviewedCount": 9, "isConsented": false }
   *   ],
   *   "edges": [
   *     { "fromNodeId": "c7f1a2b3-...", "toNodeId": "d8e4f5c6-...",
   *       "weight": 6, "avgResponseHours": 4.5 }
   *   ],
   *   "metadata": {
   *     "totalReviews": 18, "uniqueReviewers": 2, "uniqueAuthors": 2,
   *     "consentCoverage": 0.5, "silos": [], "bottlenecks": []
   *   }
   * }
   *
   * @example response — density only (Free plan)
   * HTTP 200
   * {
   *   "plan_limited": true,
   *   "avg_collaboration_density": 3.2,
   *   "weeks_in_range": 4
   * }
   *
   * @example error — date range exceeds 12 weeks
   * HTTP 400
   * { "error": { "code": "VALIDATION_ERROR",
   *   "message": "Date range cannot exceed 12 weeks (84 days).",
   *   "correlationId": "..." } }
   *
   * @example error — caller not a member of this workspace
   * HTTP 403
   * { "error": { "code": "FORBIDDEN",
   *   "message": "Not a member of this workspace.",
   *   "correlationId": "..." } }
   */
  async getCollabGraph(req: Request, res: Response): Promise<void> {
    // ── 1. Validate query params ───────────────────────────────────────────
    const parsed = CollabGraphQuerySchema.safeParse(req.query);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      res.status(400).json(buildErrorEnvelope(
        new AppError('VALIDATION_ERROR', { reason: issue?.message ?? 'Invalid query parameters.' }),
        req.correlationId,
      ));
      return;
    }

    const { workspaceId, from, to } = parsed.data;

    // ── 2. Workspace membership scope check ───────────────────────────────
    if (!req.workspaceMembership || req.workspaceMembership.workspaceId !== workspaceId) {
      res.status(403).json(buildErrorEnvelope(
        new AppError('FORBIDDEN_ROLE', { reason: 'Not a member of this workspace.' }),
        req.correlationId,
      ));
      return;
    }

    // ── 3. Build viewer context for consent projection ────────────────────
    const viewer = {
      membershipId: req.workspaceMembership.membershipId,
      userId:       req.session.userId,
      role:         req.workspaceMembership.role,
      workspaceId:  workspaceId as WorkspaceId,
    };

    // ── 4. Delegate to service ────────────────────────────────────────────
    const result = await this.collabService.getGraph(
      viewer,
      workspaceId as WorkspaceId,
      from,
      to,
    );

    // ── 5. Serialize (Rules §8.1.5 — no over-sharing) ────────────────────
    const body = CollabGraphAnyResponseSchema.parse(result);
    res.status(200).json(body);
  }
}
