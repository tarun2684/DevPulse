/**
 * exports.controller.ts — HTTP handlers for Module 13.2 Export Options.
 *
 * Route map (all under /api/v1):
 *   POST   /workspaces/:workspaceId/exports               createExport
 *   GET    /workspaces/:workspaceId/exports/:exportJobId   getExport
 *   GET    /workspaces/:workspaceId/exports                listExports
 *
 * RBAC:
 *   admin + manager  — all kinds except audit_log_csv and workspace_full
 *   admin only       — audit_log_csv and workspace_full
 *
 * Controllers validate input, invoke the service, and format output.
 * No business logic here (Rules §7.6).
 */

import { z }                          from 'zod';
import { AppError }                   from '../../shared/errors/codes.js';
import type { Request, Response }     from '../http/types.js';
import type { ExportsService }        from './exports.service.js';
import type { ExportJobId }           from './exports.repository.js';
import {
  CreateExportRequestSchema,
  ExportJobIdParamSchema,
  WorkspaceIdParamSchema,
  ExportsListQuerySchema,
} from './exports.schemas.js';
import type {
  CreateExportResponse,
  ExportJobDetail,
  ExportsListResponse,
} from './exports.schemas.js';
import type { WorkspaceId, UserId }   from '../../shared/types/branded.js';

/** Viewer context set by auth middleware. */
interface ViewerCtx {
  userId: string;
  role:   'admin' | 'manager' | 'developer';
}

/** Kinds restricted to admin only — RBAC enforced in createExport. */
const ADMIN_ONLY_KINDS = new Set(['audit_log_csv', 'workspace_full']);

// ── Handlers ─────────────────────────────────────────────────────────────────

/**
 * @openapi POST /api/v1/workspaces/{workspaceId}/exports
 *
 * Creates an export job and enqueues it for background processing.
 * Returns immediately with the exportJobId; poll GET /exports/:id for status.
 *
 * Plan gating:
 *   report_pdf            — Growth only (pdfExport)
 *   metrics_csv           — Starter + Growth (dailyReports)
 *   developer_summary_csv — Starter + Growth (dailyReports)
 *   project_summary_csv   — All plans
 *   anomaly_log_csv       — Starter + Growth (anomalyDetection)
 *   audit_log_csv         — Admin only, any plan
 *   workspace_full        — Admin only, any plan (also used by GDPR flow)
 *
 * @example request — report PDF
 * POST /api/v1/workspaces/ws-uuid/exports
 * { "kind": "report_pdf", "reportId": "8f14e2a1-..." }
 *
 * @example request — metrics CSV
 * POST /api/v1/workspaces/ws-uuid/exports
 * { "kind": "metrics_csv", "fromDate": "2026-06-01", "toDate": "2026-06-30" }
 *
 * @example response 200
 * { "exportJobId": "c1d2e3f4-a5b6-4c7d-8e9f-0a1b2c3d4e5f" }
 *
 * @example response 403 EXPORT_KIND_NOT_PERMITTED
 * { "error": { "code": "EXPORT_KIND_NOT_PERMITTED", "message": "...", "details": { "requiredCapability": "pdfExport", "currentPlan": "starter", "upgradeTo": "growth" }, "correlationId": "..." } }
 */
export async function createExport(
  req:     Request,
  res:     Response,
  service: ExportsService,
): Promise<void> {
  const { workspaceId } = WorkspaceIdParamSchema.parse(req.params);

  const viewer = (req as unknown as { viewer: ViewerCtx }).viewer;
  if (!viewer || (viewer.role !== 'admin' && viewer.role !== 'manager')) {
    throw new AppError('FORBIDDEN_ROLE', { reason: 'admin or manager role required' });
  }

  const scope = CreateExportRequestSchema.parse(req.body);

  // Admin-only kinds: enforce before handing to service.
  if (ADMIN_ONLY_KINDS.has(scope.kind) && viewer.role !== 'admin') {
    throw new AppError('FORBIDDEN_ROLE', {
      reason: `${scope.kind} exports require admin role.`,
    });
  }

  const result: CreateExportResponse = await service.requestExport(
    workspaceId as WorkspaceId,
    viewer.userId as UserId,
    scope,
  );

  res.status(200).json(result);
}

/**
 * @openapi GET /api/v1/workspaces/{workspaceId}/exports/{exportJobId}
 *
 * Returns the current status of an export job and a signed download URL when
 * status = 'ready'. The signed URL is freshly generated on each request and
 * is valid for 1 hour.
 *
 * Returns 404 when the job does not exist or belongs to another user (non-admin).
 * Returns 410 when status = 'expired' (artifact deleted after 7-day retention).
 *
 * RBAC: admin sees any job in the workspace; manager sees own exports only.
 *
 * @example response 200 — ready
 * {
 *   "id": "c1d2e3f4-a5b6-4c7d-8e9f-0a1b2c3d4e5f",
 *   "workspaceId": "3fa85f64-5717-4562-b3fc-2c963f66afa6",
 *   "requestedByUserId": "a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d",
 *   "kind": "metrics_csv",
 *   "scope": { "kind": "metrics_csv", "fromDate": "2026-06-01", "toDate": "2026-06-30" },
 *   "status": "ready",
 *   "error": null,
 *   "artifactSizeBytes": 48320,
 *   "expiresAt": "2026-07-17T09:00:00.000Z",
 *   "completedAt": "2026-07-10T09:02:15.000Z",
 *   "createdAt": "2026-07-10T09:00:00.000Z",
 *   "downloadUrl": "https://storage.example.com/signed-url-here"
 * }
 *
 * @example response 200 — pending
 * { "id": "...", "status": "pending", "downloadUrl": null, ... }
 *
 * @example response 410 EXPORT_JOB_EXPIRED
 * { "error": { "code": "EXPORT_JOB_EXPIRED", "message": "...", "correlationId": "..." } }
 */
export async function getExport(
  req:     Request,
  res:     Response,
  service: ExportsService,
): Promise<void> {
  const { workspaceId, exportJobId } = ExportJobIdParamSchema.parse(req.params);

  const viewer = (req as unknown as { viewer: ViewerCtx }).viewer;
  if (!viewer || (viewer.role !== 'admin' && viewer.role !== 'manager')) {
    throw new AppError('FORBIDDEN_ROLE', { reason: 'admin or manager role required' });
  }

  const result: ExportJobDetail = await service.getExportJob(
    workspaceId  as WorkspaceId,
    exportJobId  as ExportJobId,
    viewer.userId as UserId,
    viewer.role,
  );

  res.status(200).json(result);
}

/**
 * @openapi GET /api/v1/workspaces/{workspaceId}/exports
 *
 * Paginated list of export jobs. Admin sees all workspace exports; manager
 * sees only their own. Optionally filter by kind and/or status.
 * Cursor-based pagination, newest first, max 100 per page.
 *
 * @example request
 * GET /api/v1/workspaces/ws-uuid/exports?kind=metrics_csv&status=ready&page_size=20
 *
 * @example response 200
 * {
 *   "workspaceId": "3fa85f64-5717-4562-b3fc-2c963f66afa6",
 *   "items": [
 *     {
 *       "id": "c1d2e3f4-a5b6-4c7d-8e9f-0a1b2c3d4e5f",
 *       "workspaceId": "3fa85f64-5717-4562-b3fc-2c963f66afa6",
 *       "kind": "metrics_csv",
 *       "status": "ready",
 *       "error": null,
 *       "artifactSizeBytes": 48320,
 *       "expiresAt": "2026-07-17T09:00:00.000Z",
 *       "completedAt": "2026-07-10T09:02:15.000Z",
 *       "createdAt": "2026-07-10T09:00:00.000Z"
 *     }
 *   ],
 *   "nextCursor": null
 * }
 */
export async function listExports(
  req:     Request,
  res:     Response,
  service: ExportsService,
): Promise<void> {
  const { workspaceId } = WorkspaceIdParamSchema.parse(req.params);

  const viewer = (req as unknown as { viewer: ViewerCtx }).viewer;
  if (!viewer || (viewer.role !== 'admin' && viewer.role !== 'manager')) {
    throw new AppError('FORBIDDEN_ROLE', { reason: 'admin or manager role required' });
  }

  const query = ExportsListQuerySchema.parse(req.query);

  const result: ExportsListResponse = await service.listExports(
    workspaceId   as WorkspaceId,
    query,
    viewer.userId as UserId,
    viewer.role,
  );

  res.status(200).json(result);
}
