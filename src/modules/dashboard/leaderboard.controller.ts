/**
 * leaderboard.controller.ts
 * PRD §7.6 — Leaderboard: HTTP request handler.
 *
 * Route (mounted under /api/v1/workspaces/:workspaceId):
 *   GET /dashboard/leaderboard
 *
 * RBAC: ALL authenticated roles (developer, manager, admin) — workspace-visible
 * per PRD §7.6: "Only shows developers who have granted individual consent."
 * The consent filter is enforced in the repository, not here.
 *
 * Feature gate: FEATURE_DISABLED (404) when workspace_flags.leaderboard_enabled=false.
 * Enforced in service, not in controller.
 *
 * Input: Zod validation at controller boundary (Rules §8.3).
 */

import type { Request, Response, NextFunction } from 'express';
import { LeaderboardQuerySchema }               from './leaderboard.schemas.js';
import type { LeaderboardService }              from './leaderboard.service.js';
import { AppError }                             from '../../shared/errors/codes.js';
import type { WorkspaceId }                     from '../../shared/types/branded.js';

export class LeaderboardController {
  constructor(private readonly service: LeaderboardService) {}

  /**
   * GET /workspaces/:workspaceId/dashboard/leaderboard
   *
   * @example
   * GET /api/v1/workspaces/ws_123/dashboard/leaderboard?from=2026-06-01&to=2026-06-18
   *
   * Response 200: LeaderboardResponse (cards are unordered — no rank field)
   * Response 404: FEATURE_DISABLED when leaderboard_enabled=false
   * Response 400: Zod validation failure
   */
  getLeaderboard = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      // Authentication is assumed by the router middleware; any authenticated
      // role may access the leaderboard (PRD §7.6 — workspace-visible).
      const role = (req as any).membershipRole;
      if (!role) {
        throw new AppError('UNAUTHENTICATED');
      }

      const parsed = LeaderboardQuerySchema.safeParse(req.query);
      if (!parsed.success) {
        throw new AppError('VALIDATION_ERROR', {
          message: parsed.error.issues.map((e) => e.message).join('; '),
        });
      }

      const workspaceId = req.params['workspaceId'] as WorkspaceId;
      const { from, to } = parsed.data;

      const result = await this.service.getLeaderboard(workspaceId, from, to);

      res.status(200).json(result);
    } catch (err) {
      next(err);
    }
  };
}
