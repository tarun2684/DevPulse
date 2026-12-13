/**
 * TeamPulseController — route handler for Module 15.1 Team Pulse Dashboard.
 *
 * Route map (all under /api/v1):
 *   GET /teamhealth/pulse?workspaceId=&from=&to=
 *
 * RBAC: admin + manager + developer (all workspace roles) — PRD §15.1:
 *   "Team Pulse is workspace-visible".  Enforced by route middleware, not here.
 *
 * No consent guard — inherently aggregate data; no individual names surface
 *   anywhere in this module (Rules §4.10.1, PRD §15.1).
 *
 * Plan gate: NONE — Team Pulse is available on all plans (Free / Starter /
 *   Growth). Team-level insights are not plan-gated the same way individual
 *   insights are (PRD §12.1 comparison table).
 *
 * Cache: TeamPulseService handles Redis caching (TTL 5 min) so this
 *   controller stays thin (Rules §7.6 — controllers validate + invoke
 *   service + format; no business logic).
 *
 * Latency budget: p95 < 200 ms warm cache, < 500 ms cold (PRD §15.1).
 *
 * Rules §8.3.1 — every request validated with Zod at the controller boundary.
 * Rules §8.1.5 — response serialized through TeamPulseListResponseSchema;
 *   no accidental over-sharing.
 * Rules §8.4.1/§8.4.4 — errors are AppError subclasses; uniform envelope.
 */

import { z }                            from 'zod';
import { AppError, buildErrorEnvelope } from '../../shared/errors/codes.js';
import type { Request, Response }       from '../http/types.js';
import type { TeamPulseService }        from './team-pulse.service.js';
import type { WorkspaceId }             from '../../shared/types/branded.js';
import {
  TeamPulseQuerySchema,
  TeamPulseListResponseSchema,
} from './team-pulse.schemas.js';

export class TeamPulseController {
  constructor(private readonly pulseService: TeamPulseService) {}

  /**
   * GET /api/v1/teamhealth/pulse
   *
   * Returns pre-computed weekly team pulse snapshots for a workspace.
   * Sorted period_start ASC for chart rendering, with a latest_summary
   * object for hero-card display.
   *
   * @example request — last 8 weeks
   * GET /api/v1/teamhealth/pulse?workspaceId=ws-uuid&from=2026-05-18&to=2026-07-13
   *
   * @example request — single week
   * GET /api/v1/teamhealth/pulse?workspaceId=ws-uuid&from=2026-07-07&to=2026-07-13
   *
   * @example response
   * HTTP 200
   * {
   *   "snapshots": [
   *     {
   *       "period_start": "2026-07-07",
   *       "energy_score": 74.2,
   *       "energy_band": "high",
   *       "cycle_time_p50_seconds": 86400,
   *       "cycle_time_p90_seconds": 259200,
   *       "throughput_commits": 87,
   *       "throughput_merges": 12,
   *       "throughput_variation": 0.31,
   *       "wip_open_prs": 5,
   *       "wip_growth_direction": "stable",
   *       "computed_at": "2026-07-14T00:20:00.000Z"
   *     }
   *   ],
   *   "latest_summary": {
   *     "period_start": "2026-07-07",
   *     "energy_score": 74.2,
   *     "energy_band": "high",
   *     "cycle_time_p50_seconds": 86400,
   *     "cycle_time_p90_seconds": 259200,
   *     "throughput_commits": 87,
   *     "throughput_merges": 12,
   *     "throughput_variation": 0.31,
   *     "wip_open_prs": 5,
   *     "wip_growth_direction": "stable",
   *     "computed_at": "2026-07-14T00:20:00.000Z"
   *   }
   * }
   *
   * @example response — no snapshots yet (new workspace)
   * HTTP 200
   * { "snapshots": [], "latest_summary": null }
   *
   * @example error — date range exceeds 52 weeks
   * HTTP 400
   * { "error": { "code": "VALIDATION_ERROR", "message": "Date range cannot exceed 52 weeks (364 days)", "correlationId": "..." } }
   *
   * @example error — caller not a member of this workspace
   * HTTP 403
   * { "error": { "code": "FORBIDDEN", "message": "Not a member of this workspace.", "correlationId": "..." } }
   */
  async getTeamPulse(req: Request, res: Response): Promise<void> {
    // ── 1. Validate query params (Rules §8.3.1, §8.3.2) ──────────────────
    const parsed = TeamPulseQuerySchema.safeParse(req.query);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      res.status(400).json(buildErrorEnvelope(
        new AppError('VALIDATION_ERROR', { reason: issue?.message ?? 'Invalid query parameters.' }),
        req.correlationId,
      ));
      return;
    }

    const { workspaceId, from, to } = parsed.data;

    // ── 2. Workspace membership check ─────────────────────────────────────
    // The caller must belong to this workspace. Route middleware has already
    // authenticated the session; here we verify workspace scope.
    // req.workspaceMembership is populated by the workspace-scope middleware
    // (pattern used by all workspace-scoped routes — anomaly, insights, etc.)
    if (!req.workspaceMembership || req.workspaceMembership.workspaceId !== workspaceId) {
      res.status(403).json(buildErrorEnvelope(
        new AppError('FORBIDDEN_ROLE', { reason: 'Not a member of this workspace.' }),
        req.correlationId,
      ));
      return;
    }

    // ── 3. Delegate to service (cache + DB read) ──────────────────────────
    const result = await this.pulseService.getRange(
      workspaceId as WorkspaceId,
      from,
      to,
    );

    // ── 4. Serialize through schema (Rules §8.1.5 — no over-sharing) ─────
    const body = TeamPulseListResponseSchema.parse(result);
    res.status(200).json(body);
  }
}
