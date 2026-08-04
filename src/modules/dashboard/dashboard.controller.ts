/**
 * dashboard.controller.ts
 * PRD §7.1 — KPI Dashboard shell endpoint.
 *
 * Route map (all under /api/v1):
 *   GET  /workspaces/:workspaceId/dashboard/meta
 *
 * What this endpoint returns:
 *   - The fully resolved date range and filter parameters (so the client can
 *     display the active filter state in the UI shell).
 *   - The AI Today's Pulse card when view=team (team-level insights only —
 *     no ConsentGuard needed per PRD §4.3).
 *   - The consent fingerprint (used by the browser to key subsequent KPI
 *     requests so it knows when to re-fetch individual data).
 *   - Cache metadata (TTL hint for the browser-side SWR interval).
 *
 * ConsentGuard:
 *   This endpoint does NOT return individual KPI data.  Individual KPIs live
 *   in Module 7.3 (separate endpoints).  However, if developer_membership_id
 *   filter(s) are supplied, the controller validates that the caller MAY view
 *   those developers (ConsentGuard.assertCanView per membership) and returns
 *   a per-membership consent_decisions map so the client knows which tabs to
 *   enable.
 *
 * Rules §7.6: controllers validate input, invoke a service, format output.
 *              No business logic here.
 * Rules §8.3.1: every request validated with Zod.
 */

import { z }                              from 'zod';
import { AppError, buildErrorEnvelope }   from '../../shared/errors/codes.js';
import { buildDashboardCacheKey, getOrSet, resolveTtl } from '../../shared/cache/dashboard-cache.js';
import { DashboardQuerySchema }           from './dashboard.schemas.js';
import type { Request, Response }         from '../http/types.js';
import type { DashboardService }          from './dashboard.service.js';
import type { ConsentGuard, ViewerContext } from '../consent/consent.guard.js';
import type { WorkspaceId, MembershipId, ConsentDecision } from '../../shared/types/branded.js';
import type { Redis }                     from 'ioredis';

const WorkspaceIdParam = z.object({ workspaceId: z.string().uuid() });

/** Workspace row shape fetched from req.workspace (set by auth middleware). */
interface WorkspaceContext {
  id:               string;
  timezone:         string;
  retention_months: number;
}

export class DashboardController {
  constructor(
    private readonly dashboardService: DashboardService,
    private readonly consentGuard:     ConsentGuard,
    private readonly redis:            Redis,
  ) {}

  /**
   * GET /workspaces/:workspaceId/dashboard/meta
   *
   * Validates the dashboard query (date range, filters, view), expands
   * presets, checks the retention boundary, and returns the resolved shell
   * state plus AI Today's Pulse (when view=team).
   *
   * Consent decisions for any supplied developer_membership_id filters are
   * resolved and included in the response (decision: 'full' | 'aggregate_only'
   * | 'blocked').  The client uses these to decide which individual-data
   * widgets to request from Module 7.3.
   *
   * Response shape:
   * ```json
   * {
   *   "resolved": {
   *     "view": "team",
   *     "date_from": "2026-06-12",
   *     "date_to":   "2026-06-18",
   *     "project_ids":    [],
   *     "membership_ids": [],
   *     "repository_ids": []
   *   },
   *   "consent_fingerprint": "abc123...",
   *   "consent_decisions": {},
   *   "today_pulse": { ... } | null,
   *   "cache_ttl_hint_s": 60
   * }
   * ```
   *
   * @example
   * GET /api/v1/workspaces/ws-uuid/dashboard/meta?view=team&preset=last_7_days
   * @example
   * GET /api/v1/workspaces/ws-uuid/dashboard/meta?view=individual&date_from=2026-06-01&date_to=2026-06-15&developer_membership_id=mem-uuid-1
   */
  async getMeta(req: Request, res: Response): Promise<void> {
    const { workspaceId } = WorkspaceIdParam.parse(req.params);
    const query           = DashboardQuerySchema.parse(req.query);

    const workspace = (req as unknown as { workspace: WorkspaceContext }).workspace;
    if (!workspace || workspace.id !== workspaceId) {
      throw new AppError('NOT_FOUND', { resource: 'workspace' });
    }

    const viewer: ViewerContext = (req as unknown as { viewer: ViewerContext }).viewer;

    // Resolve date range + consent fingerprint.
    const resolved = await this.dashboardService.resolveParams(
      workspaceId as WorkspaceId,
      query,
      workspace.retention_months,
      workspace.timezone,
    );

    // Resolve consent decisions for any explicit membership filters.
    const consentDecisions: Record<string, ConsentDecision | 'blocked'> = {};

    if (query.developer_membership_id.length > 0) {
      const decisionMap = await this.consentGuard.buildDecisionMap(
        viewer,
        query.developer_membership_id as MembershipId[],
        'metrics',
      );
      for (const [mid, decision] of decisionMap.entries()) {
        consentDecisions[mid] = decision;
      }
    }

    const isBusinessHours = this.dashboardService.isBusinessHours(workspace.timezone);
    const ttl = resolveTtl(resolved.view, isBusinessHours);

    const cacheKey = buildDashboardCacheKey({
      workspaceId,
      view:               resolved.view,
      dateFrom:           resolved.dateFrom,
      dateTo:             resolved.dateTo,
      projectIds:         resolved.projectIds,
      membershipIds:      resolved.membershipIds,
      repositoryIds:      resolved.repositoryIds,
      consentFingerprint: resolved.consentFingerprint,
    });

    type MetaPayload = {
      resolved:             typeof resolvedOut;
      consent_fingerprint:  string;
      consent_decisions:    typeof consentDecisions;
      today_pulse:          unknown | null;
      cache_ttl_hint_s:     number;
    };

    const resolvedOut = {
      view:            resolved.view,
      date_from:       resolved.dateFrom,
      date_to:         resolved.dateTo,
      project_ids:     resolved.projectIds,
      membership_ids:  resolved.membershipIds,
      repository_ids:  resolved.repositoryIds,
    };

    const payload = await getOrSet<MetaPayload>(
      this.redis,
      cacheKey,
      ttl,
      async () => {
        // AI Today's Pulse — team view only.
        let todayPulse: unknown | null = null;
        if (resolved.view === 'team') {
          todayPulse = await this.dashboardService.getTodaysPulse(
            workspaceId as WorkspaceId,
            resolved.dateTo, // "today" = end of resolved range
          );
        }

        return {
          resolved:            resolvedOut,
          consent_fingerprint: resolved.consentFingerprint,
          consent_decisions:   consentDecisions,
          today_pulse:         todayPulse,
          cache_ttl_hint_s:    ttl,
        };
      },
    );

    res.status(200).json(payload);
  }
}
