/**
 * goals.controller.ts — Module 9.4 Personal Goal Setting (PRD §9.4).
 *
 * Routes:
 *   GET    /api/v1/workspaces/:workspaceId/me/goals
 *   POST   /api/v1/workspaces/:workspaceId/me/goals
 *   PATCH  /api/v1/workspaces/:workspaceId/me/goals/:goalId
 *   DELETE /api/v1/workspaces/:workspaceId/me/goals/:goalId
 *   GET    /api/v1/workspaces/:workspaceId/me/preferences
 *   PATCH  /api/v1/workspaces/:workspaceId/me/preferences
 *
 * Privacy:
 *   - All /me/* paths resolve membership_id from the authenticated session.
 *   - NEVER accepts a membershipId from a path or query param.
 *   - No ConsentGuard — developer accessing own data (PRD §9, task spec).
 *   - Growth plan only — service throws FEATURE_NOT_IN_PLAN on Free/Starter.
 *   - No manager or admin can reach these endpoints.
 *
 * Rules §7.6   — controller validates input, invokes service, formats output.
 * Rules §8.1.5 — response projected through Zod to prevent over-sharing.
 * Rules §8.3.1 — every request validated with Zod at this boundary.
 *
 * @example
 * // POST /api/v1/workspaces/3fa.../me/goals
 * // Body: { "kind": "commit_frequency", "target": { "per_week": 10 }, "periodType": "weekly" }
 * // → 201 { "id": "...", "kind": "commit_frequency", ... }
 *
 * @example
 * // GET /api/v1/workspaces/3fa.../me/goals?status=active
 * // → 200 { "items": [...] }
 *
 * @example
 * // DELETE /api/v1/workspaces/3fa.../me/goals/:goalId
 * // → 204 (no body)
 */

import { z }                              from 'zod';
import { AppError, buildErrorEnvelope }   from '../../shared/errors/codes.js';
import { toWorkspaceId, toUserId }        from '../../shared/types/branded.js';
import {
  ListGoalsQuerySchema,
  ListGoalsResponseSchema,
  GoalSchema,
  CreateGoalBodySchema,
  UpdateGoalBodySchema,
  MePreferencesSchema,
  UpdatePreferencesBodySchema,
} from './goals.schemas.js';
import type { Request, Response }         from '../http/types.js';
import type { GoalsService }              from './goals.service.js';

// ---------------------------------------------------------------------------
// Shared path param schemas
// ---------------------------------------------------------------------------

const WorkspacePathSchema = z.object({
  workspaceId: z.string().uuid('workspaceId must be a valid UUID'),
});

const GoalPathSchema = z.object({
  workspaceId: z.string().uuid('workspaceId must be a valid UUID'),
  goalId:      z.string().uuid('goalId must be a valid UUID'),
});

// ---------------------------------------------------------------------------
// Controller
// ---------------------------------------------------------------------------

export class GoalsController {
  constructor(private readonly service: GoalsService) {}

  // ── GET /me/goals ─────────────────────────────────────────────────────────

  /**
   * @example
   * GET /api/v1/workspaces/3fa.../me/goals?status=active&kind=commit_frequency
   * → 200 { "items": [ { "id": "...", "kind": "commit_frequency", ... } ] }
   */
  async listGoals(req: Request, res: Response): Promise<void> {
    const correlationId = (req.headers['x-correlation-id'] as string | undefined) ?? 'unknown';

    const pathResult = WorkspacePathSchema.safeParse(req.params);
    if (!pathResult.success) {
      const err = new AppError('VALIDATION_ERROR', { fields: pathResult.error.flatten().fieldErrors });
      res.status(err.status).json(buildErrorEnvelope(err, correlationId));
      return;
    }

    const queryResult = ListGoalsQuerySchema.safeParse(req.query);
    if (!queryResult.success) {
      const err = new AppError('VALIDATION_ERROR', { fields: queryResult.error.flatten().fieldErrors });
      res.status(err.status).json(buildErrorEnvelope(err, correlationId));
      return;
    }

    if (!req.user?.userId) {
      const err = new AppError('UNAUTHENTICATED');
      res.status(err.status).json(buildErrorEnvelope(err, correlationId));
      return;
    }

    try {
      const data = await this.service.listGoals(
        toUserId(req.user.userId as string),
        toWorkspaceId(pathResult.data.workspaceId),
        queryResult.data,
      );
      res.status(200).json(ListGoalsResponseSchema.parse(data));
    } catch (err) {
      this.#handleError(err, res, correlationId);
    }
  }

  // ── POST /me/goals ────────────────────────────────────────────────────────

  /**
   * @example
   * POST /api/v1/workspaces/3fa.../me/goals
   * { "kind": "commit_frequency", "target": { "per_week": 10 }, "periodType": "weekly" }
   * → 201 { "id": "...", "kind": "commit_frequency", "status": "active", ... }
   */
  async createGoal(req: Request, res: Response): Promise<void> {
    const correlationId = (req.headers['x-correlation-id'] as string | undefined) ?? 'unknown';

    const pathResult = WorkspacePathSchema.safeParse(req.params);
    if (!pathResult.success) {
      const err = new AppError('VALIDATION_ERROR', { fields: pathResult.error.flatten().fieldErrors });
      res.status(err.status).json(buildErrorEnvelope(err, correlationId));
      return;
    }

    const bodyResult = CreateGoalBodySchema.safeParse(req.body);
    if (!bodyResult.success) {
      const err = new AppError('VALIDATION_ERROR', { fields: bodyResult.error.flatten().fieldErrors });
      res.status(err.status).json(buildErrorEnvelope(err, correlationId));
      return;
    }

    if (!req.user?.userId) {
      const err = new AppError('UNAUTHENTICATED');
      res.status(err.status).json(buildErrorEnvelope(err, correlationId));
      return;
    }

    try {
      const goal = await this.service.createGoal(
        toUserId(req.user.userId as string),
        toWorkspaceId(pathResult.data.workspaceId),
        bodyResult.data,
      );
      res.status(201).json(GoalSchema.parse(goal));
    } catch (err) {
      this.#handleError(err, res, correlationId);
    }
  }

  // ── PATCH /me/goals/:goalId ───────────────────────────────────────────────

  /**
   * @example
   * PATCH /api/v1/workspaces/3fa.../me/goals/abc...
   * { "target": { "per_week": 15 } }
   * → 200 { "id": "abc...", "target": { "per_week": 15 }, ... }
   */
  async updateGoal(req: Request, res: Response): Promise<void> {
    const correlationId = (req.headers['x-correlation-id'] as string | undefined) ?? 'unknown';

    const pathResult = GoalPathSchema.safeParse(req.params);
    if (!pathResult.success) {
      const err = new AppError('VALIDATION_ERROR', { fields: pathResult.error.flatten().fieldErrors });
      res.status(err.status).json(buildErrorEnvelope(err, correlationId));
      return;
    }

    const bodyResult = UpdateGoalBodySchema.safeParse(req.body);
    if (!bodyResult.success) {
      const err = new AppError('VALIDATION_ERROR', { fields: bodyResult.error.flatten().fieldErrors });
      res.status(err.status).json(buildErrorEnvelope(err, correlationId));
      return;
    }

    if (!req.user?.userId) {
      const err = new AppError('UNAUTHENTICATED');
      res.status(err.status).json(buildErrorEnvelope(err, correlationId));
      return;
    }

    try {
      const goal = await this.service.updateGoal(
        toUserId(req.user.userId as string),
        toWorkspaceId(pathResult.data.workspaceId),
        pathResult.data.goalId,
        bodyResult.data,
      );
      res.status(200).json(GoalSchema.parse(goal));
    } catch (err) {
      this.#handleError(err, res, correlationId);
    }
  }

  // ── DELETE /me/goals/:goalId ──────────────────────────────────────────────

  /**
   * Soft-deletes the goal (sets status='abandoned').
   * Returns 204 No Content on success.
   *
   * @example
   * DELETE /api/v1/workspaces/3fa.../me/goals/abc...
   * → 204 (no body)
   */
  async abandonGoal(req: Request, res: Response): Promise<void> {
    const correlationId = (req.headers['x-correlation-id'] as string | undefined) ?? 'unknown';

    const pathResult = GoalPathSchema.safeParse(req.params);
    if (!pathResult.success) {
      const err = new AppError('VALIDATION_ERROR', { fields: pathResult.error.flatten().fieldErrors });
      res.status(err.status).json(buildErrorEnvelope(err, correlationId));
      return;
    }

    if (!req.user?.userId) {
      const err = new AppError('UNAUTHENTICATED');
      res.status(err.status).json(buildErrorEnvelope(err, correlationId));
      return;
    }

    try {
      await this.service.abandonGoal(
        toUserId(req.user.userId as string),
        toWorkspaceId(pathResult.data.workspaceId),
        pathResult.data.goalId,
      );
      res.status(204).end();
    } catch (err) {
      this.#handleError(err, res, correlationId);
    }
  }

  // ── GET /me/preferences ───────────────────────────────────────────────────

  /**
   * @example
   * GET /api/v1/workspaces/3fa.../me/preferences
   * → 200 { "aiEncouragementOptIn": false }
   */
  async getPreferences(req: Request, res: Response): Promise<void> {
    const correlationId = (req.headers['x-correlation-id'] as string | undefined) ?? 'unknown';

    const pathResult = WorkspacePathSchema.safeParse(req.params);
    if (!pathResult.success) {
      const err = new AppError('VALIDATION_ERROR', { fields: pathResult.error.flatten().fieldErrors });
      res.status(err.status).json(buildErrorEnvelope(err, correlationId));
      return;
    }

    if (!req.user?.userId) {
      const err = new AppError('UNAUTHENTICATED');
      res.status(err.status).json(buildErrorEnvelope(err, correlationId));
      return;
    }

    try {
      const prefs = await this.service.getPreferences(
        toUserId(req.user.userId as string),
        toWorkspaceId(pathResult.data.workspaceId),
      );
      res.status(200).json(MePreferencesSchema.parse(prefs));
    } catch (err) {
      this.#handleError(err, res, correlationId);
    }
  }

  // ── PATCH /me/preferences ─────────────────────────────────────────────────

  /**
   * @example
   * PATCH /api/v1/workspaces/3fa.../me/preferences
   * { "aiEncouragementOptIn": true }
   * → 200 { "aiEncouragementOptIn": true }
   */
  async updatePreferences(req: Request, res: Response): Promise<void> {
    const correlationId = (req.headers['x-correlation-id'] as string | undefined) ?? 'unknown';

    const pathResult = WorkspacePathSchema.safeParse(req.params);
    if (!pathResult.success) {
      const err = new AppError('VALIDATION_ERROR', { fields: pathResult.error.flatten().fieldErrors });
      res.status(err.status).json(buildErrorEnvelope(err, correlationId));
      return;
    }

    const bodyResult = UpdatePreferencesBodySchema.safeParse(req.body);
    if (!bodyResult.success) {
      const err = new AppError('VALIDATION_ERROR', { fields: bodyResult.error.flatten().fieldErrors });
      res.status(err.status).json(buildErrorEnvelope(err, correlationId));
      return;
    }

    if (!req.user?.userId) {
      const err = new AppError('UNAUTHENTICATED');
      res.status(err.status).json(buildErrorEnvelope(err, correlationId));
      return;
    }

    try {
      const prefs = await this.service.updatePreferences(
        toUserId(req.user.userId as string),
        toWorkspaceId(pathResult.data.workspaceId),
        bodyResult.data,
      );
      res.status(200).json(MePreferencesSchema.parse(prefs));
    } catch (err) {
      this.#handleError(err, res, correlationId);
    }
  }

  // ── Error handler ─────────────────────────────────────────────────────────

  #handleError(err: unknown, res: Response, correlationId: string): void {
    if (err instanceof AppError) {
      res.status(err.status).json(buildErrorEnvelope(err, correlationId));
      return;
    }
    const internal = new AppError('INTERNAL_ERROR');
    res.status(internal.status).json(buildErrorEnvelope(internal, correlationId));
  }
}
