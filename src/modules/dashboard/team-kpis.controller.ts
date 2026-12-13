/**
 * team-kpis.controller.ts
 * PRD §7.2 — Team KPI Dashboard: HTTP request handlers.
 *
 * Routes (mounted under /api/v1/workspaces/:workspaceId):
 *   GET /dashboard/team             — team KPI rollup (manager + admin)
 *   GET /dashboard/team/today-pulse — Today's Pulse card (manager + admin)
 *
 * RBAC: developer role → 403 FORBIDDEN (Rules §6.1). Both endpoints share
 * the same gate because team aggregates are manager/admin domain.
 *
 * Input validation: Zod at the controller boundary (Rules §3.2).
 * No ConsentGuard: team data is anonymous workspace-level aggregate (PRD §4.3).
 */

import type { Request, Response, NextFunction } from 'express';
import { TeamKpiQuerySchema }                    from './team-kpis.schemas.js';
import type { TeamKpisService }                  from './team-kpis.service.js';
import { AppError }                              from '../../shared/errors/codes.js';
import type { WorkspaceId }                      from '../../shared/types/branded.js';

// Roles that may view team KPI data.
const ALLOWED_ROLES = new Set(['manager', 'admin']);

export class TeamKpisController {
  constructor(
    private readonly service: TeamKpisService,
  ) {}

  // ---------------------------------------------------------------------------
  // GET /workspaces/:workspaceId/dashboard/team
  // ---------------------------------------------------------------------------

  /**
   * Returns rolled-up team KPI metrics across the requested date range.
   *
   * Query params: from (required), to (required), project_id (optional UUID).
   *
   * @example
   * GET /api/v1/workspaces/ws_123/dashboard/team?from=2026-06-01&to=2026-06-18
   */
  getTeamKpis = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      this.#assertRole(req);

      const parsed = TeamKpiQuerySchema.safeParse(req.query);
      if (!parsed.success) {
        throw new AppError('VALIDATION_ERROR', {
          message: parsed.error.issues.map((e) => e.message).join('; '),
        });
      }

      const { from, to, project_id } = parsed.data;
      const workspaceId = req.params['workspaceId'] as WorkspaceId;

      const result = await this.service.getTeamKpis(
        workspaceId,
        from,
        to,
        project_id ?? null,
      );

      res.status(200).json(result);
    } catch (err) {
      next(err);
    }
  };

  // ---------------------------------------------------------------------------
  // GET /workspaces/:workspaceId/dashboard/team/today-pulse
  // ---------------------------------------------------------------------------

  /**
   * Returns the Today's Pulse card: team insights + optional LLM narrative
   * for today in the workspace timezone.
   *
   * Workspace timezone is read from `req.workspace.timezone` (set by the
   * workspace middleware). Falls back to UTC when not available.
   *
   * @example
   * GET /api/v1/workspaces/ws_123/dashboard/team/today-pulse
   */
  getTodayPulse = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      this.#assertRole(req);

      const workspaceId = req.params['workspaceId'] as WorkspaceId;
      // req.workspace is set by workspace resolution middleware; timezone default = UTC.
      const workspaceTz: string = (req as any).workspace?.timezone ?? 'UTC';

      const result = await this.service.getTodayPulse(workspaceId, workspaceTz);
      res.status(200).json(result);
    } catch (err) {
      next(err);
    }
  };

  // ---------------------------------------------------------------------------
  // Private helpers
  // ---------------------------------------------------------------------------

  /** Throws FORBIDDEN when the authenticated user's role is not manager or admin. */
  #assertRole(req: Request): void {
    const role: string | undefined = (req as any).membershipRole;
    if (!role || !ALLOWED_ROLES.has(role)) {
      throw new AppError('FORBIDDEN_ROLE');
    }
  }
}
