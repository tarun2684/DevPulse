/**
 * week-in-code.controller.ts — Module 9.2 My Week in Code (PRD §9.2).
 *
 * Routes:
 *   GET  /api/v1/workspaces/:workspaceId/me/week-in-code
 *   POST /api/v1/workspaces/:workspaceId/me/week-in-code/share
 *
 * Privacy:
 *   - Developer-self only: membership_id resolved from session (no path param).
 *   - No ConsentGuard: developer viewing own data.
 *   - Growth plan only: service throws FEATURE_NOT_IN_PLAN on others.
 *
 * Rules §7.6   — controller validates input, invokes service, formats output.
 * Rules §8.1.5 — responses projected through Zod schemas before returning.
 * Rules §8.3.1 — all input validated with Zod at this boundary.
 *
 * @example
 * // GET /api/v1/workspaces/3fa.../me/week-in-code
 * // → 200 { latestNarrative: '...', weekMetrics: {...}, streakBadge: {...}, ... }
 *
 * @example
 * // POST /api/v1/workspaces/3fa.../me/week-in-code/share
 * // → 201 { shareId: 'uuid', signedUrl: '...', expiresAt: '...' }
 */

import { z }                             from 'zod';
import { AppError, buildErrorEnvelope }  from '../../shared/errors/codes.js';
import { toWorkspaceId, toUserId }       from '../../shared/types/branded.js';
import {
  WeekInCodeResponseSchema,
  ShareImageResponseSchema,
} from './week-in-code.schemas.js';
import type { Request, Response }        from '../http/types.js';
import type { WeekInCodeService }        from './week-in-code.service.js';

// ---------------------------------------------------------------------------
// Path schemas
// ---------------------------------------------------------------------------

const WorkspacePathSchema = z.object({
  workspaceId: z.string().uuid('workspaceId must be a valid UUID'),
});

// ---------------------------------------------------------------------------
// Controller
// ---------------------------------------------------------------------------

export class WeekInCodeController {
  constructor(private readonly service: WeekInCodeService) {}

  // ── GET /me/week-in-code ─────────────────────────────────────────────────

  /**
   * Returns the developer's latest weekly narrative, week metrics, streak
   * badge, health nudges, and most recent share image URL.
   *
   * @example
   * GET /api/v1/workspaces/3fa.../me/week-in-code
   * → 200 {
   *     "latestNarrative": "This week you deepened your engagement...",
   *     "weekMetrics": { "weekStart": "2026-06-29", "commits": 18, ... },
   *     "streakBadge": { "earned": true, "currentStreak": 7 },
   *     "healthSignalNudges": [{ "type": "late_night_pattern", "message": "..." }],
   *     "shareImageUrl": null
   *   }
   */
  async getWeekInCode(req: Request, res: Response): Promise<void> {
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
      const data = await this.service.getWeekInCode(
        toUserId(req.user.userId as string),
        toWorkspaceId(pathResult.data.workspaceId),
      );
      res.status(200).json(WeekInCodeResponseSchema.parse(data));
    } catch (err) {
      this.#handleError(err, res, correlationId);
    }
  }

  // ── POST /me/week-in-code/share ───────────────────────────────────────────

  /**
   * Generates a shareable image card for the developer's current week
   * narrative and returns a signed URL.
   *
   * Rate limited to 5 shares per day per user (WEEK_IN_CODE_SHARE_RATE_LIMIT).
   *
   * @example
   * POST /api/v1/workspaces/3fa.../me/week-in-code/share
   * → 201 { "shareId": "uuid", "signedUrl": "https://...", "expiresAt": "2026-08-02T..." }
   */
  async createShareImage(req: Request, res: Response): Promise<void> {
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
      const result = await this.service.createShareImage(
        toUserId(req.user.userId as string),
        toWorkspaceId(pathResult.data.workspaceId),
      );
      res.status(201).json(ShareImageResponseSchema.parse(result));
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
