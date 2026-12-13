/**
 * project-kpis.controller.ts
 * PRD §7.4 — Project KPI Dashboard: HTTP request handler.
 *
 * Route (mounted under /api/v1/workspaces/:workspaceId):
 *   GET /dashboard/project/:projectId
 *
 * RBAC: manager + admin only. Developer role → 403 (Rules §6.1, PRD §14.7).
 * Input: Zod validation at controller boundary (Rules §8.3).
 * Consent: enforced in service via ConsentGuard.buildDecisionMap().
 */

import type { Request, Response, NextFunction } from 'express';
import { ProjectKpiQuerySchema }                 from './project-kpis.schemas.js';
import type { ProjectKpisService }               from './project-kpis.service.js';
import { AppError }                              from '../../shared/errors/codes.js';
import type { WorkspaceId, MembershipId, Role }  from '../../shared/types/branded.js';

const ALLOWED_ROLES = new Set<Role>(['manager', 'admin']);

export class ProjectKpisController {
  constructor(private readonly service: ProjectKpisService) {}

  /**
   * GET /workspaces/:workspaceId/dashboard/project/:projectId
   *
   * @example
   * GET /api/v1/workspaces/ws_123/dashboard/project/proj_456?from=2026-06-01&to=2026-06-18
   */
  getProjectKpis = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const role: Role | undefined = (req as any).membershipRole;
      if (!role || !ALLOWED_ROLES.has(role)) {
        throw new AppError('FORBIDDEN_ROLE');
      }

      const parsed = ProjectKpiQuerySchema.safeParse(req.query);
      if (!parsed.success) {
        throw new AppError('VALIDATION_ERROR', {
          message: parsed.error.issues.map((e) => e.message).join('; '),
        });
      }

      const workspaceId = req.params['workspaceId'] as WorkspaceId;
      const projectId   = req.params['projectId']   as string;
      const { from, to } = parsed.data;

      // Build viewer context for ConsentGuard
      const viewer = {
        membershipId: (req as any).membershipId as MembershipId,
        userId:       (req as any).userId       as string,
        role,
        workspaceId,
      };

      const result = await this.service.getProjectKpis(
        viewer, workspaceId, projectId, from, to,
      );

      res.status(200).json(result);
    } catch (err) {
      next(err);
    }
  };
}
