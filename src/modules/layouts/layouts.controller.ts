/**
 * layouts.controller.ts
 * PRD §7.1 — Saved layouts: route handlers.
 *
 * Route map (all under /api/v1/workspaces/:workspaceId):
 *   GET    /layouts                — list caller's layouts
 *   POST   /layouts                — create layout          (Growth only)
 *   PATCH  /layouts/:layoutId      — update layout          (Growth only, owner)
 *   DELETE /layouts/:layoutId      — delete layout          (Growth only, owner)
 *   POST   /layouts/:layoutId/default — set as default      (Growth only, owner)
 *
 * Layouts are personal — scoped to the calling user. Managers cannot view or
 * manage another user's layouts. No ConsentGuard needed: layout config stores
 * widget positions only, no individual developer data.
 *
 * Rules §7.6: controllers validate input, invoke a service, format output.
 * Rules §8.3.1: every request validated with Zod at this boundary.
 * Rules §8.4.1: only AppError subclasses thrown in product code.
 */

import { z }                              from 'zod';
import { buildErrorEnvelope }             from '../../shared/errors/codes.js';
import { CreateLayoutBodySchema, PatchLayoutBodySchema } from './layouts.schemas.js';
import type { Request, Response }         from '../http/types.js';
import type { LayoutsService }            from './layouts.service.js';
import type { WorkspaceId }               from '../../shared/types/branded.js';

const WorkspaceIdParam = z.object({ workspaceId: z.string().uuid() });
const LayoutIdParam    = z.object({ workspaceId: z.string().uuid(), layoutId: z.string().uuid() });

/** Extracts the authenticated user's ID from req (set by auth middleware). */
function callerUserId(req: Request): string {
  const userId = (req as unknown as { userId?: string }).userId;
  if (!userId) throw new Error('userId not set by auth middleware');
  return userId;
}

export class LayoutsController {
  constructor(private readonly service: LayoutsService) {}

  /**
   * GET /workspaces/:workspaceId/layouts
   *
   * Returns all saved layouts for the calling user in this workspace.
   * Always 200; returns `plan_eligible: false` for non-Growth plans.
   *
   * Response:
   * ```json
   * {
   *   "items": [ { "id": "...", "name": "Sprint View", "config": {...}, "is_default": true, ... } ],
   *   "plan_eligible": true
   * }
   * ```
   *
   * @example
   * GET /api/v1/workspaces/ws-uuid/layouts
   */
  async list(req: Request, res: Response): Promise<void> {
    const { workspaceId } = WorkspaceIdParam.parse(req.params);
    const userId          = callerUserId(req);

    const { layouts, plan_eligible } = await this.service.list(
      workspaceId as WorkspaceId,
      userId,
    );

    res.status(200).json({ items: layouts, plan_eligible });
  }

  /**
   * POST /workspaces/:workspaceId/layouts
   *
   * Creates a new saved layout. Growth plan only.
   *
   * Request body:
   * ```json
   * {
   *   "name": "My Sprint View",
   *   "config": {
   *     "widgets": [
   *       { "key": "team_kpis", "position": { "col": 0, "row": 0, "w": 12, "h": 4 }, "visible": true }
   *     ]
   *   },
   *   "is_default": false
   * }
   * ```
   *
   * @example
   * POST /api/v1/workspaces/ws-uuid/layouts
   */
  async create(req: Request, res: Response): Promise<void> {
    const { workspaceId } = WorkspaceIdParam.parse(req.params);
    const userId          = callerUserId(req);
    const body            = CreateLayoutBodySchema.parse(req.body);

    const layout = await this.service.create(
      workspaceId as WorkspaceId,
      userId,
      body,
    );

    res.status(201).json(layout);
  }

  /**
   * PATCH /workspaces/:workspaceId/layouts/:layoutId
   *
   * Updates name and/or config. Growth plan only. Caller must own the layout.
   *
   * Request body:
   * ```json
   * { "name": "Renamed View" }
   * ```
   *
   * @example
   * PATCH /api/v1/workspaces/ws-uuid/layouts/layout-uuid
   */
  async update(req: Request, res: Response): Promise<void> {
    const { workspaceId, layoutId } = LayoutIdParam.parse(req.params);
    const userId                    = callerUserId(req);
    const body                      = PatchLayoutBodySchema.parse(req.body);

    const layout = await this.service.update(
      workspaceId as WorkspaceId,
      userId,
      layoutId,
      body,
    );

    res.status(200).json(layout);
  }

  /**
   * DELETE /workspaces/:workspaceId/layouts/:layoutId
   *
   * Deletes a layout. Growth plan only. Caller must own the layout.
   *
   * @example
   * DELETE /api/v1/workspaces/ws-uuid/layouts/layout-uuid
   */
  async delete(req: Request, res: Response): Promise<void> {
    const { workspaceId, layoutId } = LayoutIdParam.parse(req.params);
    const userId                    = callerUserId(req);

    await this.service.delete(
      workspaceId as WorkspaceId,
      userId,
      layoutId,
    );

    res.status(204).send();
  }

  /**
   * POST /workspaces/:workspaceId/layouts/:layoutId/default
   *
   * Sets the given layout as the caller's default for this workspace.
   * Clears any previous default in the same transaction.
   * Growth plan only. Caller must own the layout.
   *
   * @example
   * POST /api/v1/workspaces/ws-uuid/layouts/layout-uuid/default
   */
  async setDefault(req: Request, res: Response): Promise<void> {
    const { workspaceId, layoutId } = LayoutIdParam.parse(req.params);
    const userId                    = callerUserId(req);

    const layout = await this.service.setDefault(
      workspaceId as WorkspaceId,
      userId,
      layoutId,
    );

    res.status(200).json(layout);
  }
}
