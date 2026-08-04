/**
 * audit.controller.ts — REST controllers for Module 11.8 Audit Log.
 *
 * Endpoints:
 *   GET  /api/v1/workspaces/:workspaceId/audit-log
 *   GET  /api/v1/workspaces/:workspaceId/audit-log/summary
 *   POST /api/v1/workspaces/:workspaceId/audit-log/export
 *
 * RBAC: all three endpoints are admin-only.  The RbacGuard middleware is applied
 * at route registration (same pattern as workspaces.controller.ts §126, §159, §190).
 * Controllers do NOT re-check role; RbacGuard has already rejected non-admins with 403.
 *
 * No ConsentGuard is needed: the audit log stores only UUIDs, action strings, and
 * JSONB metadata — never individual developer identities beyond their user ID.
 * Accidental secrets in metadata are redacted by AuditService before response.
 *
 * Rules:
 *   §7.6  — controllers validate input, invoke service, format output. No business logic.
 *   §8.1.5 — response serialized through Zod schema, no accidental over-sharing.
 *   §8.3.1 — every request validated at boundary with Zod.
 *   §8.1.6 — non-2xx on error, never 200 with ok:false.
 *   §8.1.7 — POST /export accepts Idempotency-Key header.
 */

import type { Request, Response, NextFunction } from 'express';
import { z }                                     from 'zod';
import type { AuditService }                     from './audit.service.js';
import type { WorkspaceId, UserId }              from '../../shared/types/branded.js';
import {
  AuditLogListQuerySchema,
  AuditLogSummaryQuerySchema,
  AuditLogExportBodySchema,
  AuditLogListResponseSchema,
  AuditLogSummaryResponseSchema,
  AuditLogExportResponseSchema,
} from './audit.schemas.js';

// ── Shared param schema ───────────────────────────────────────────────────────

const WorkspaceIdParam = z.object({
  workspaceId: z.string().uuid(),
});

// ── GET /workspaces/:workspaceId/audit-log ────────────────────────────────────

/**
 * Paginated audit log list.  Sorted created_at DESC.  Cursor-based pagination.
 * Metadata JSONB has secret keys redacted before returning.
 *
 * Auth: admin (RbacGuard at route registration).
 *
 * @example
 * GET /api/v1/workspaces/ws-uuid/audit-log?actionType=consent.%25&from=2026-06-01T00%3A00%3A00Z&limit=50
 * → 200 {
 *     "items": [{
 *       "id": "1234",
 *       "workspaceId": "ws-uuid",
 *       "actorUserId": "user-uuid",
 *       "actorName": "Alice Smith",
 *       "actionType": "consent.state_changed",
 *       "targetType": "membership",
 *       "targetId": "membership-uuid",
 *       "targetRef": "membership:membership-uuid",
 *       "priorState": null,
 *       "newState": null,
 *       "metadata": { "newConsentState": "individual_consent" },
 *       "createdAt": "2026-06-01T12:34:56.000Z"
 *     }],
 *     "nextCursor": "eyJjcmVhdGVkQXQiOiIyMDI2LTA2LTAxVDEyOjM0OjU2LjAwMFoiLCJpZCI6IjEyMzQifQ"
 *   }
 */
export function makeListHandler(service: AuditService) {
  return async function listAuditLog(
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> {
    try {
      const { workspaceId } = WorkspaceIdParam.parse(req.params);
      const query           = AuditLogListQuerySchema.parse(req.query);

      const result = await service.list(workspaceId as WorkspaceId, query);

      res.status(200).json(AuditLogListResponseSchema.parse(result));
    } catch (err) {
      next(err);
    }
  };
}

// ── GET /workspaces/:workspaceId/audit-log/summary ────────────────────────────

/**
 * Aggregated summary: total events, top actors, top action types, daily counts.
 * Used by the admin dashboard summary card.
 *
 * Auth: admin (RbacGuard at route registration).
 *
 * @example
 * GET /api/v1/workspaces/ws-uuid/audit-log/summary?from=2026-06-01T00:00:00Z&to=2026-06-30T23:59:59Z
 * → 200 {
 *     "totalEvents": 1840,
 *     "topActors": [{ "actorUserId": "user-uuid", "actorName": "Alice", "count": 312 }],
 *     "topActionTypes": [{ "actionType": "auth.login_success", "count": 500 }],
 *     "dailyEventCounts": [{ "day": "2026-06-01", "count": 60 }]
 *   }
 */
export function makeSummaryHandler(service: AuditService) {
  return async function auditLogSummary(
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> {
    try {
      const { workspaceId } = WorkspaceIdParam.parse(req.params);
      const query           = AuditLogSummaryQuerySchema.parse(req.query);

      const result = await service.summary(workspaceId as WorkspaceId, query);

      res.status(200).json(AuditLogSummaryResponseSchema.parse(result));
    } catch (err) {
      next(err);
    }
  };
}

// ── POST /workspaces/:workspaceId/audit-log/export ────────────────────────────

/**
 * Enqueues a CSV export job for the audit log matching the given filters.
 * Delivery of the CSV is handled asynchronously by the export.csv BullMQ worker
 * (Module 13.2).
 *
 * Auth: admin (RbacGuard at route registration).
 * Idempotency-Key header accepted to prevent duplicate export jobs on retry.
 *
 * @example
 * POST /api/v1/workspaces/ws-uuid/audit-log/export
 * Idempotency-Key: client-uuid
 * { "from": "2026-06-01T00:00:00Z", "to": "2026-06-30T23:59:59Z" }
 * → 202 { "exportJobId": "bull-job-id" }
 */
export function makeExportHandler(service: AuditService) {
  return async function enqueueAuditLogExport(
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> {
    try {
      const { workspaceId } = WorkspaceIdParam.parse(req.params);
      const body            = AuditLogExportBodySchema.parse(req.body);
      const actorUserId     = req.user.userId as UserId;

      const result = await service.enqueueExport(
        workspaceId as WorkspaceId,
        actorUserId,
        body,
      );

      res.status(202).json(AuditLogExportResponseSchema.parse(result));
    } catch (err) {
      next(err);
    }
  };
}
