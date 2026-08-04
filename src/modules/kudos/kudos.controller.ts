/**
 * kudos.controller.ts — Module 9.5 Kudos and Peer Recognition (PRD §9.5).
 *
 * Routes:
 *   POST GET /api/v1/kudos
 *   GET  /api/v1/me/kudos
 *   GET  /api/v1/team/kudos
 *
 * Authorization model:
 *   - POST /kudos:   any active membership.
 *   - GET /me/kudos: derives membership from session (same pattern as /me/dashboard).
 *   - GET /team/kudos: any active workspace member including developer role — ALL roles allowed.
 *
 * ConsentGuard: NOT applied to any kudos endpoint.  Kudos are workspace-visible
 * by design — no individual consent gate applies (PRD §9.5, task spec).
 *
 * Plan gating: NONE — kudos available on all plans (Free/Starter/Growth).
 *
 * Rules §7.6  — controller validates input, invokes service, formats output.
 * Rules §8.1.5 — response projected through Zod to prevent over-sharing.
 * Rules §8.3.1 — every request validated with Zod at this boundary.
 *
 * @example
 * // POST /api/v1/kudos
 * // Body: { "toMembershipId": "...", "targetKind": "pr", "targetRef": "...", "message": "Great fix!" }
 * // Response 201: { "kudosId": "uuid", "outcome": "created" }
 *
 * @example
 * // GET /api/v1/me/kudos?limit=50&offset=0
 * // Response 200: { "received": [...], "given": [...] }
 *
 * @example
 * // GET /api/v1/team/kudos
 * // Response 200: { "topGivers": [...], "topReceivers": [...], "totalThisWeek": 5, "totalAllTime": 120 }
 */

import { z }                              from 'zod';
import { AppError, buildErrorEnvelope }   from '../../shared/errors/codes.js';
import { toWorkspaceId, toUserId }        from '../../shared/types/branded.js';
import {
  SendKudosBodySchema,
  SendKudosResponseSchema,
  MyKudosQuerySchema,
  MyKudosResponseSchema,
  TeamKudosSummarySchema,
} from './kudos.schemas.js';
import type { Request, Response }         from '../http/types.js';
import type { KudosService }              from './kudos.service.js';

// ---------------------------------------------------------------------------
// Path param schemas
// ---------------------------------------------------------------------------

const WorkspacePathSchema = z.object({
  workspaceId: z.string().uuid('workspaceId must be a valid UUID'),
});

// ---------------------------------------------------------------------------
// Controller
// ---------------------------------------------------------------------------

export class KudosController {
  constructor(private readonly service: KudosService) {}

  // ── POST /api/v1/kudos ────────────────────────────────────────────────────

  /**
   * Sends a kudos from the authenticated user to another member.
   * The workspace is derived from the toMembershipId's workspace (the service
   * validates both memberships share the same workspace and the caller is in it).
   *
   * Requires workspaceId in path so the standard workspace-scoped auth middleware
   * can enforce the caller is a member before the service is invoked.
   *
   * Route: POST /api/v1/workspaces/:workspaceId/kudos
   *
   * @example
   * POST /api/v1/workspaces/3fa85f64-5717-4562-b3fc-2c963f66afa6/kudos
   * { "toMembershipId": "...", "targetKind": "pr", "targetRef": "...", "message": "Excellent work!" }
   * → 201 { "kudosId": "uuid", "outcome": "created" }
   * → 200 { "kudosId": null, "outcome": "already_sent" }  (idempotent duplicate)
   */
  async sendKudos(req: Request, res: Response): Promise<void> {
    const correlationId = (req.headers['x-correlation-id'] as string | undefined) ?? 'unknown';

    const pathResult = WorkspacePathSchema.safeParse(req.params);
    if (!pathResult.success) {
      const err = new AppError('VALIDATION_ERROR', { fields: pathResult.error.flatten().fieldErrors });
      res.status(err.status).json(buildErrorEnvelope(err, correlationId));
      return;
    }

    const bodyResult = SendKudosBodySchema.safeParse(req.body);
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

    // Zod has already validated body.toMembershipId !== fromMembershipId via the
    // caller's session — self-send check in service catches same-membership IDs.
    try {
      const result = await this.service.sendKudos(
        toUserId(req.user.userId as string),
        toWorkspaceId(pathResult.data.workspaceId),
        bodyResult.data,
      );

      const parsed = SendKudosResponseSchema.parse(result);
      const status = parsed.outcome === 'created' ? 201 : 200;
      res.status(status).json(parsed);
    } catch (err) {
      if (err instanceof AppError) {
        res.status(err.status).json(buildErrorEnvelope(err, correlationId));
        return;
      }
      const internal = new AppError('INTERNAL_ERROR');
      res.status(internal.status).json(buildErrorEnvelope(internal, correlationId));
    }
  }

  // ── GET /api/v1/workspaces/:workspaceId/me/kudos ─────────────────────────

  /**
   * Returns kudos received and given by the authenticated user's membership
   * in the workspace.  Membership is ALWAYS derived from session — never from
   * a request parameter (PRD §9, task spec).
   *
   * @example
   * GET /api/v1/workspaces/3fa85f64-5717-4562-b3fc-2c963f66afa6/me/kudos?limit=50&offset=0
   * → 200 { "received": [...], "given": [...] }
   */
  async getMyKudos(req: Request, res: Response): Promise<void> {
    const correlationId = (req.headers['x-correlation-id'] as string | undefined) ?? 'unknown';

    const pathResult = WorkspacePathSchema.safeParse(req.params);
    if (!pathResult.success) {
      const err = new AppError('VALIDATION_ERROR', { fields: pathResult.error.flatten().fieldErrors });
      res.status(err.status).json(buildErrorEnvelope(err, correlationId));
      return;
    }

    const queryResult = MyKudosQuerySchema.safeParse(req.query);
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
      const data = await this.service.getMyKudos(
        toUserId(req.user.userId as string),
        toWorkspaceId(pathResult.data.workspaceId),
        queryResult.data,
      );

      res.status(200).json(MyKudosResponseSchema.parse(data));
    } catch (err) {
      if (err instanceof AppError) {
        res.status(err.status).json(buildErrorEnvelope(err, correlationId));
        return;
      }
      const internal = new AppError('INTERNAL_ERROR');
      res.status(internal.status).json(buildErrorEnvelope(internal, correlationId));
    }
  }

  // ── GET /api/v1/workspaces/:workspaceId/team/kudos ────────────────────────

  /**
   * Returns workspace-level kudos aggregates.  ALL roles (developer, manager,
   * admin) may call this endpoint — no consent guard.
   *
   * @example
   * GET /api/v1/workspaces/3fa85f64-5717-4562-b3fc-2c963f66afa6/team/kudos
   * → 200 { "topGivers": [...], "topReceivers": [...], "totalThisWeek": 5, "totalAllTime": 120 }
   */
  async getTeamKudos(req: Request, res: Response): Promise<void> {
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
      const summary = await this.service.getTeamSummary(
        toWorkspaceId(pathResult.data.workspaceId),
      );

      res.status(200).json(TeamKudosSummarySchema.parse(summary));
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
