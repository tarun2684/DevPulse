/**
 * scheduled-exports.controller.ts — HTTP handlers for Module 13.3 Scheduled Export.
 *
 * Route map (all under /api/v1):
 *   POST   /workspaces/:workspaceId/scheduled-exports          createScheduledExport
 *   GET    /workspaces/:workspaceId/scheduled-exports          listScheduledExports
 *   PATCH  /scheduled-exports/:scheduledExportId               updateScheduledExport
 *   DELETE /scheduled-exports/:scheduledExportId               deleteScheduledExport
 *
 * RBAC:
 *   admin only       — POST, PATCH, DELETE
 *   admin + manager  — GET (read-only for managers)
 *
 * No business logic — validate input, invoke service, format output (Rules §7.6).
 */

import { AppError }                          from '../../shared/errors/codes.js';
import type { Request, Response }            from '../http/types.js';
import type { WorkspaceId, UserId }          from '../../shared/types/branded.js';
import type { ScheduledExportsService }      from './scheduled-exports.service.js';
import type { ScheduledExportId }           from './scheduled-exports.repository.js';
import {
  CreateScheduledExportSchema,
  UpdateScheduledExportSchema,
  WorkspaceIdParamSchema,
  ScheduledExportIdParamSchema,
} from './scheduled-exports.schemas.js';

/** Viewer context set by auth middleware. */
interface ViewerCtx {
  userId: string;
  role:   'admin' | 'manager' | 'developer';
}

// ── Guards ────────────────────────────────────────────────────────────────────

function requireAdmin(viewer: ViewerCtx): void {
  if (viewer.role !== 'admin') {
    throw new AppError('FORBIDDEN_ROLE', {
      required: 'admin',
      actual:   viewer.role,
    });
  }
}

function requireAdminOrManager(viewer: ViewerCtx): void {
  if (viewer.role !== 'admin' && viewer.role !== 'manager') {
    throw new AppError('FORBIDDEN_ROLE', {
      required: 'admin or manager',
      actual:   viewer.role,
    });
  }
}

// ── Handlers ─────────────────────────────────────────────────────────────────

/**
 * POST /api/v1/workspaces/:workspaceId/scheduled-exports
 *
 * Creates a recurring export schedule. Growth plan only.
 * Computes initial next_run_at from frequency + workspace timezone.
 * Writes audit log in same transaction.
 *
 * RBAC: admin only.
 *
 * @example
 * POST /api/v1/workspaces/3fa85f64-.../scheduled-exports
 * {
 *   "recipientEmail": "finance@acme.com",
 *   "frequency": "weekly",
 *   "kind": "metrics_csv",
 *   "scope": { "kind": "metrics_csv" }
 * }
 * → 201 { id, workspaceId, kind, recipientEmail, frequency, scope, active, nextRunAt, ... }
 */
export async function createScheduledExport(
  req:     Request,
  res:     Response,
  service: ScheduledExportsService,
  viewer:  ViewerCtx,
): Promise<void> {
  requireAdmin(viewer);

  const { workspaceId } = WorkspaceIdParamSchema.parse(req.params);
  const body            = CreateScheduledExportSchema.parse(req.body);

  const result = await service.createScheduledExport(
    workspaceId as WorkspaceId,
    viewer.userId as UserId,
    body,
  );

  res.status(201).json(result);
}

/**
 * GET /api/v1/workspaces/:workspaceId/scheduled-exports
 *
 * Returns all scheduled exports for the workspace (active + inactive), newest first.
 * Managers can view but cannot create/edit/delete.
 *
 * RBAC: admin + manager.
 *
 * @example
 * GET /api/v1/workspaces/3fa85f64-.../scheduled-exports
 * → 200 { workspaceId, items: [...] }
 */
export async function listScheduledExports(
  req:     Request,
  res:     Response,
  service: ScheduledExportsService,
  viewer:  ViewerCtx,
): Promise<void> {
  requireAdminOrManager(viewer);

  const { workspaceId } = WorkspaceIdParamSchema.parse(req.params);
  const result          = await service.listScheduledExports(workspaceId as WorkspaceId);

  res.status(200).json(result);
}

/**
 * PATCH /api/v1/scheduled-exports/:scheduledExportId
 *
 * Partial update — any combination of recipientEmail, frequency, kind, scope, active.
 * When frequency changes, next_run_at is recomputed automatically.
 * When active is set to true (re-activation), next_run_at is NOT reset —
 * the existing schedule resumes at its next_run_at.
 * Writes audit log in same transaction.
 *
 * RBAC: admin only.
 *
 * @example
 * PATCH /api/v1/scheduled-exports/d1e2f3a4-...
 * { "active": false }
 * → 200 { ...updatedScheduledExport }
 */
export async function updateScheduledExport(
  req:     Request,
  res:     Response,
  service: ScheduledExportsService,
  viewer:  ViewerCtx,
): Promise<void> {
  requireAdmin(viewer);

  const { scheduledExportId } = ScheduledExportIdParamSchema.parse(req.params);
  // workspaceId must be resolved by the service from the row (not a URL param here)
  // but we need it for scoping — the client passes it as a header or the router
  // provides it via a workspace-scoped middleware. For simplicity we read from
  // req.workspaceId (set by workspace auth middleware, same pattern as exports).
  const workspaceId = (req as Request & { workspaceId?: string }).workspaceId;
  if (!workspaceId) throw new AppError('WORKSPACE_NOT_FOUND');

  const patch  = UpdateScheduledExportSchema.parse(req.body);
  const result = await service.updateScheduledExport(
    scheduledExportId as ScheduledExportId,
    workspaceId as WorkspaceId,
    viewer.userId as UserId,
    patch,
  );

  res.status(200).json(result);
}

/**
 * DELETE /api/v1/scheduled-exports/:scheduledExportId
 *
 * Hard-deletes the scheduled export row and writes an audit log entry.
 * In-flight export_jobs already enqueued from this schedule are not affected —
 * they will complete normally (they have no FK back to scheduled_exports).
 *
 * RBAC: admin only.
 *
 * @example
 * DELETE /api/v1/scheduled-exports/d1e2f3a4-...
 * → 204 No Content
 */
export async function deleteScheduledExport(
  req:     Request,
  res:     Response,
  service: ScheduledExportsService,
  viewer:  ViewerCtx,
): Promise<void> {
  requireAdmin(viewer);

  const { scheduledExportId } = ScheduledExportIdParamSchema.parse(req.params);
  const workspaceId = (req as Request & { workspaceId?: string }).workspaceId;
  if (!workspaceId) throw new AppError('WORKSPACE_NOT_FOUND');

  await service.deleteScheduledExport(
    scheduledExportId as ScheduledExportId,
    workspaceId as WorkspaceId,
    viewer.userId as UserId,
  );

  res.status(204).send();
}
