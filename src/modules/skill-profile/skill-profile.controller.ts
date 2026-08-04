/**
 * skill-profile.controller.ts — Module 9.6 Skill and Focus Profile (PRD §9.6).
 *
 * Routes:
 *   GET   /api/v1/workspaces/:workspaceId/me/skill-profile
 *   PATCH /api/v1/workspaces/:workspaceId/me/skill-profile/share
 *   GET   /api/v1/workspaces/:workspaceId/dashboard/individual/:membershipId/skill-profile
 *
 * Privacy:
 *   - /me/ paths: developer-self only (membership resolved from session).
 *   - dashboard path: manager/admin RBAC enforced here; returns 404 — not 403 —
 *     when not shared (do not reveal profile existence to manager).
 *   - NO ConsentGuard applied: skill profile sharing is its own independent
 *     gate from metrics_consent (PRD §9.6).
 *   - Growth plan only: service throws FEATURE_NOT_IN_PLAN for other plans.
 *
 * Rules §7.6   — controller validates input, invokes service, formats output.
 * Rules §8.1.5 — responses projected through Zod schemas before returning.
 * Rules §8.3.1 — all input validated at this boundary.
 *
 * @example
 * // GET /api/v1/workspaces/3fa.../me/skill-profile
 * // → 200 { dimensions: [...], history: [...], sharedWithManager: false, computedAt: '...' }
 *
 * @example
 * // PATCH /api/v1/workspaces/3fa.../me/skill-profile/share
 * // { "sharedWithManager": true }
 * // → 200 { "sharedWithManager": true }
 *
 * @example
 * // GET /api/v1/workspaces/3fa.../dashboard/individual/mid-uuid/skill-profile
 * // → 200 { membershipId: '...', dimensions: [...], computedAt: '...' }
 * // → 404 if not shared or worker hasn't run yet
 */

import { z }                             from 'zod';
import { AppError, buildErrorEnvelope }  from '../../shared/errors/codes.js';
import { toWorkspaceId, toUserId, toMembershipId } from '../../shared/types/branded.js';
import {
  SkillProfileResponseSchema,
  SkillProfileManagerViewSchema,
  ShareUpdateResponseSchema,
  UpdateShareBodySchema,
} from './skill-profile.schemas.js';
import type { Request, Response }        from '../http/types.js';
import type { SkillProfileService }      from './skill-profile.service.js';

// ---------------------------------------------------------------------------
// Path schemas
// ---------------------------------------------------------------------------

const WorkspacePathSchema = z.object({
  workspaceId: z.string().uuid('workspaceId must be a valid UUID'),
});

const MembershipPathSchema = z.object({
  workspaceId:  z.string().uuid('workspaceId must be a valid UUID'),
  membershipId: z.string().uuid('membershipId must be a valid UUID'),
});

// ---------------------------------------------------------------------------
// Controller
// ---------------------------------------------------------------------------

export class SkillProfileController {
  constructor(private readonly service: SkillProfileService) {}

  // ── GET /me/skill-profile ─────────────────────────────────────────────────

  /**
   * Returns the developer's full skill profile including history.
   * Throws 404 if the worker hasn't computed a profile yet.
   *
   * @example
   * GET /api/v1/workspaces/3fa.../me/skill-profile
   * → 200 {
   *     "dimensions": [
   *       { "name": "Frontend", "score": 72 },
   *       { "name": "Backend", "score": 55 },
   *       { "name": "Testing", "score": 40 },
   *       { "name": "Refactoring", "score": 88 },
   *       { "name": "Documentation", "score": 30 }
   *     ],
   *     "history": [ { "computedAt": "2026-06-27T06:00:00Z", "dimensions": [...] } ],
   *     "sharedWithManager": false,
   *     "computedAt": "2026-07-04T06:00:00Z"
   *   }
   */
  async getMyProfile(req: Request, res: Response): Promise<void> {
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
      const data = await this.service.getMyProfile(
        toUserId(req.user.userId as string),
        toWorkspaceId(pathResult.data.workspaceId),
      );
      res.status(200).json(SkillProfileResponseSchema.parse(data));
    } catch (err) {
      this.#handleError(err, res, correlationId);
    }
  }

  // ── PATCH /me/skill-profile/share ─────────────────────────────────────────

  /**
   * Developer opts-in or out of sharing their skill profile with the manager.
   * Writes audit log in same transaction.
   *
   * @example
   * PATCH /api/v1/workspaces/3fa.../me/skill-profile/share
   * { "sharedWithManager": true }
   * → 200 { "sharedWithManager": true }
   */
  async updateSharing(req: Request, res: Response): Promise<void> {
    const correlationId = (req.headers['x-correlation-id'] as string | undefined) ?? 'unknown';

    const pathResult = WorkspacePathSchema.safeParse(req.params);
    if (!pathResult.success) {
      const err = new AppError('VALIDATION_ERROR', { fields: pathResult.error.flatten().fieldErrors });
      res.status(err.status).json(buildErrorEnvelope(err, correlationId));
      return;
    }

    const bodyResult = UpdateShareBodySchema.safeParse(req.body);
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
      const result = await this.service.updateSharing(
        toUserId(req.user.userId as string),
        toWorkspaceId(pathResult.data.workspaceId),
        bodyResult.data,
      );
      res.status(200).json(ShareUpdateResponseSchema.parse(result));
    } catch (err) {
      this.#handleError(err, res, correlationId);
    }
  }

  // ── GET /dashboard/individual/:membershipId/skill-profile ─────────────────

  /**
   * Manager/Admin view.  Returns 404 (not 403) when not shared or not found.
   * RBAC enforced by route middleware — this handler assumes requester is
   * Manager or Admin.
   *
   * @example
   * GET /api/v1/workspaces/3fa.../dashboard/individual/mid-uuid/skill-profile
   * → 200 { "membershipId": "uuid", "dimensions": [...], "computedAt": "..." }
   * → 404 { error: { code: "SKILL_PROFILE_NOT_FOUND", ... } }
   */
  async getSharedProfile(req: Request, res: Response): Promise<void> {
    const correlationId = (req.headers['x-correlation-id'] as string | undefined) ?? 'unknown';

    const pathResult = MembershipPathSchema.safeParse(req.params);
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
      const data = await this.service.getSharedProfile(
        toUserId(req.user.userId as string),
        toMembershipId(pathResult.data.membershipId),
        toWorkspaceId(pathResult.data.workspaceId),
      );
      res.status(200).json(SkillProfileManagerViewSchema.parse(data));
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
