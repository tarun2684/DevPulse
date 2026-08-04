/**
 * transparency.controller.ts — Module 9.3 Transparency Mode (PRD §9.3).
 *
 * Routes:
 *   GET    /api/v1/workspaces/:workspaceId/me/transparency
 *   POST   /api/v1/workspaces/:workspaceId/me/transparency/notes
 *   PATCH  /api/v1/workspaces/:workspaceId/me/transparency/notes/:noteId
 *   DELETE /api/v1/workspaces/:workspaceId/me/transparency/notes/:noteId
 *
 * Privacy:
 *   - All /me/transparency paths resolve membership_id from the authenticated
 *     session ONLY.  No membershipId accepted from path or query params.
 *   - No ConsentGuard — developer always sees their own data (PRD §9.3).
 *   - Growth plan only — service throws FEATURE_NOT_IN_PLAN on others.
 *
 * Rules §7.6   — controller validates input, invokes service, formats output.
 * Rules §8.1.5 — response projected through Zod before returning.
 * Rules §8.3.1 — every request validated with Zod at this boundary.
 *
 * @example
 * // GET /api/v1/workspaces/3fa.../me/transparency
 * // → 200 { commitContextScoreBreakdown: {...}, flagsAboutMe: { insights: [...], anomalies: [...] } }
 *
 * @example
 * // POST /api/v1/workspaces/3fa.../me/transparency/notes
 * // { "insightId": "uuid", "body": "Context: refactoring sprint." }
 * // → 201 { "id": "uuid", "insightId": "uuid", ... }
 *
 * @example
 * // DELETE /api/v1/workspaces/3fa.../me/transparency/notes/:noteId
 * // → 204 (no body)
 */

import { z }                              from 'zod';
import { AppError, buildErrorEnvelope }   from '../../shared/errors/codes.js';
import { toWorkspaceId, toUserId }        from '../../shared/types/branded.js';
import {
  TransparencyQuerySchema,
  TransparencyResponseSchema,
  FlagNoteSchema,
  CreateFlagNoteBodySchema,
  UpdateFlagNoteBodySchema,
} from './transparency.schemas.js';
import type { Request, Response }         from '../http/types.js';
import type { TransparencyService }       from './transparency.service.js';

// ---------------------------------------------------------------------------
// Path schemas
// ---------------------------------------------------------------------------

const WorkspacePathSchema = z.object({
  workspaceId: z.string().uuid('workspaceId must be a valid UUID'),
});

const NotePathSchema = z.object({
  workspaceId: z.string().uuid('workspaceId must be a valid UUID'),
  noteId:      z.string().uuid('noteId must be a valid UUID'),
});

// ---------------------------------------------------------------------------
// Controller
// ---------------------------------------------------------------------------

export class TransparencyController {
  constructor(private readonly service: TransparencyService) {}

  // ── GET /me/transparency ──────────────────────────────────────────────────

  /**
   * @example
   * GET /api/v1/workspaces/3fa.../me/transparency
   * → 200 { commitContextScoreBreakdown: {...}, flagsAboutMe: { insights: [], anomalies: [] } }
   */
  async getTransparency(req: Request, res: Response): Promise<void> {
    const correlationId = (req.headers['x-correlation-id'] as string | undefined) ?? 'unknown';

    const pathResult = WorkspacePathSchema.safeParse(req.params);
    if (!pathResult.success) {
      const err = new AppError('VALIDATION_ERROR', { fields: pathResult.error.flatten().fieldErrors });
      res.status(err.status).json(buildErrorEnvelope(err, correlationId));
      return;
    }

    const queryResult = TransparencyQuerySchema.safeParse(req.query);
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
      const data = await this.service.getTransparency(
        toUserId(req.user.userId as string),
        toWorkspaceId(pathResult.data.workspaceId),
        queryResult.data,
      );
      res.status(200).json(TransparencyResponseSchema.parse(data));
    } catch (err) {
      this.#handleError(err, res, correlationId);
    }
  }

  // ── POST /me/transparency/notes ───────────────────────────────────────────

  /**
   * @example
   * POST /api/v1/workspaces/3fa.../me/transparency/notes
   * { "insightId": "uuid", "body": "Context: we had a refactoring sprint." }
   * → 201 { "id": "uuid", "insightId": "uuid", "body": "...", "sharedWithManager": false, ... }
   */
  async createFlagNote(req: Request, res: Response): Promise<void> {
    const correlationId = (req.headers['x-correlation-id'] as string | undefined) ?? 'unknown';

    const pathResult = WorkspacePathSchema.safeParse(req.params);
    if (!pathResult.success) {
      const err = new AppError('VALIDATION_ERROR', { fields: pathResult.error.flatten().fieldErrors });
      res.status(err.status).json(buildErrorEnvelope(err, correlationId));
      return;
    }

    const bodyResult = CreateFlagNoteBodySchema.safeParse(req.body);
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
      const note = await this.service.createFlagNote(
        toUserId(req.user.userId as string),
        toWorkspaceId(pathResult.data.workspaceId),
        bodyResult.data,
      );
      res.status(201).json(FlagNoteSchema.parse(note));
    } catch (err) {
      this.#handleError(err, res, correlationId);
    }
  }

  // ── PATCH /me/transparency/notes/:noteId ──────────────────────────────────

  /**
   * @example
   * PATCH /api/v1/workspaces/3fa.../me/transparency/notes/abc...
   * { "sharedWithManager": true }
   * → 200 { "id": "abc...", "sharedWithManager": true, ... }
   */
  async updateFlagNote(req: Request, res: Response): Promise<void> {
    const correlationId = (req.headers['x-correlation-id'] as string | undefined) ?? 'unknown';

    const pathResult = NotePathSchema.safeParse(req.params);
    if (!pathResult.success) {
      const err = new AppError('VALIDATION_ERROR', { fields: pathResult.error.flatten().fieldErrors });
      res.status(err.status).json(buildErrorEnvelope(err, correlationId));
      return;
    }

    const bodyResult = UpdateFlagNoteBodySchema.safeParse(req.body);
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
      const note = await this.service.updateFlagNote(
        toUserId(req.user.userId as string),
        toWorkspaceId(pathResult.data.workspaceId),
        pathResult.data.noteId,
        bodyResult.data,
      );
      res.status(200).json(FlagNoteSchema.parse(note));
    } catch (err) {
      this.#handleError(err, res, correlationId);
    }
  }

  // ── DELETE /me/transparency/notes/:noteId ─────────────────────────────────

  /**
   * Soft-deletes a flag note.
   * Returns 204 No Content on success.
   *
   * @example
   * DELETE /api/v1/workspaces/3fa.../me/transparency/notes/abc...
   * → 204 (no body)
   */
  async deleteFlagNote(req: Request, res: Response): Promise<void> {
    const correlationId = (req.headers['x-correlation-id'] as string | undefined) ?? 'unknown';

    const pathResult = NotePathSchema.safeParse(req.params);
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
      await this.service.deleteFlagNote(
        toUserId(req.user.userId as string),
        toWorkspaceId(pathResult.data.workspaceId),
        pathResult.data.noteId,
      );
      res.status(204).end();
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
