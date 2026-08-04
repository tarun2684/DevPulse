/**
 * snapshots.controller.ts — HTTP handlers for Module 13.4 Shareable Snapshots.
 *
 * Route map (all under /api/v1):
 *   POST   /workspaces/:workspaceId/snapshots              createSnapshot
 *   GET    /workspaces/:workspaceId/snapshots              listSnapshots
 *   GET    /snapshots/:token                               getSnapshot   (PUBLIC — no auth)
 *   PATCH  /workspaces/:workspaceId/snapshots/:snapshotId/extend   extendSnapshot
 *   POST   /workspaces/:workspaceId/snapshots/:snapshotId/revoke   revokeSnapshot
 *   DELETE /workspaces/:workspaceId/snapshots/:snapshotId          deleteSnapshot
 *
 * RBAC:
 *   createSnapshot   — admin or manager (Growth plan)
 *   listSnapshots    — admin or manager
 *   getSnapshot      — public, no auth (token IS the credential)
 *   extendSnapshot   — admin or snapshot creator
 *   revokeSnapshot   — admin or snapshot creator
 *   deleteSnapshot   — admin only
 */

import { AppError }                 from '../../shared/errors/codes.js';
import type { Request, Response }   from '../http/types.js';
import type { SnapshotsService }    from './snapshots.service.js';
import type { SnapshotId }          from './snapshots.repository.js';
import type { WorkspaceId, UserId, MembershipId } from '../../shared/types/branded.js';
import {
  CreateSnapshotRequestSchema,
  ExtendSnapshotRequestSchema,
  WorkspaceIdParamSchema,
  SnapshotIdParamSchema,
  SnapshotTokenParamSchema,
  SnapshotsListQuerySchema,
} from './snapshots.schemas.js';

/** Viewer context injected by auth middleware. */
interface ViewerCtx {
  userId:       string;
  membershipId: string;
  role:         'admin' | 'manager' | 'developer';
}

function requireAdminOrManager(viewer: ViewerCtx | undefined): asserts viewer is ViewerCtx & { role: 'admin' | 'manager' } {
  if (!viewer || (viewer.role !== 'admin' && viewer.role !== 'manager')) {
    throw new AppError('FORBIDDEN_ROLE', { reason: 'admin or manager role required' });
  }
}

function requireAdmin(viewer: ViewerCtx | undefined): asserts viewer is ViewerCtx & { role: 'admin' } {
  if (!viewer || viewer.role !== 'admin') {
    throw new AppError('FORBIDDEN_ROLE', { reason: 'admin role required' });
  }
}

// ── Handlers ─────────────────────────────────────────────────────────────────

/**
 * @openapi POST /api/v1/workspaces/{workspaceId}/snapshots
 *
 * Creates a shareable read-only snapshot of the specified dashboard view.
 * The raw access token is returned ONCE and cannot be recovered.
 * Snapshot content is frozen at creation time — consent changes after creation
 * do NOT affect existing snapshots (PRD §13.4).
 *
 * Growth plan only. RBAC: admin or manager.
 *
 * @example request — team view
 * POST /api/v1/workspaces/ws-uuid/snapshots
 * {
 *   "viewKind": "team",
 *   "scope": { "kind": "team", "dateRange": { "fromDate": "2026-07-01", "toDate": "2026-07-10" } },
 *   "expiresInDays": 30
 * }
 *
 * @example response 200
 * {
 *   "snapshotId": "d1e2f3a4-b5c6-4d7e-8f9a-0b1c2d3e4f5a",
 *   "shareUrl": "https://app.devpulse.io/api/v1/snapshots/Zm9vYmFy...",
 *   "expiresAt": "2026-08-09T09:00:00.000Z"
 * }
 */
export async function createSnapshot(
  req:     Request,
  res:     Response,
  service: SnapshotsService,
): Promise<void> {
  const { workspaceId } = WorkspaceIdParamSchema.parse(req.params);
  const viewer = (req as unknown as { viewer: ViewerCtx }).viewer;
  requireAdminOrManager(viewer);

  const body = CreateSnapshotRequestSchema.parse(req.body);

  const result = await service.createSnapshot(
    workspaceId   as WorkspaceId,
    viewer.userId as UserId,
    viewer.membershipId as MembershipId,
    viewer.role,
    body,
  );

  res.status(200).json(result);
}

/**
 * @openapi GET /api/v1/workspaces/{workspaceId}/snapshots
 *
 * Paginated list of snapshots for the workspace. Does NOT return the raw token
 * or full rendered_payload — metadata only.
 *
 * RBAC: admin or manager.
 *
 * @example response 200
 * {
 *   "workspaceId": "3fa85f64-5717-4562-b3fc-2c963f66afa6",
 *   "items": [
 *     {
 *       "id": "d1e2f3a4-b5c6-4d7e-8f9a-0b1c2d3e4f5a",
 *       "viewKind": "team",
 *       "scope": { "kind": "team", "dateRange": { "fromDate": "2026-07-01", "toDate": "2026-07-10" } },
 *       "createdAt": "2026-07-10T09:00:00.000Z",
 *       "expiresAt": "2026-08-09T09:00:00.000Z",
 *       "extendedCount": 0,
 *       "revokedAt": null,
 *       "viewCount": 3,
 *       "lastViewedAt": "2026-07-10T14:30:00.000Z"
 *     }
 *   ],
 *   "nextCursor": null
 * }
 */
export async function listSnapshots(
  req:     Request,
  res:     Response,
  service: SnapshotsService,
): Promise<void> {
  const { workspaceId } = WorkspaceIdParamSchema.parse(req.params);
  const viewer = (req as unknown as { viewer: ViewerCtx }).viewer;
  requireAdminOrManager(viewer);

  const query = SnapshotsListQuerySchema.parse(req.query);
  const result = await service.listSnapshots(workspaceId as WorkspaceId, query);

  res.status(200).json(result);
}

/**
 * @openapi GET /api/v1/snapshots/{token}
 *
 * Public endpoint — no authentication required. The token IS the credential.
 * Returns the frozen rendered_payload from creation time.
 *
 * Returns 410 if the token is not found, expired, or revoked.
 * Increments view_count and writes 'snapshot.viewed' to the audit log.
 *
 * Rate limit: 60 requests/minute/IP (Backend Rules §11.5.4).
 *
 * @example response 200
 * {
 *   "snapshotId": "d1e2f3a4-b5c6-4d7e-8f9a-0b1c2d3e4f5a",
 *   "viewKind": "team",
 *   "scope": { "kind": "team", "dateRange": { "fromDate": "2026-07-01", "toDate": "2026-07-10" } },
 *   "renderedPayload": { "from": "2026-07-01", "to": "2026-07-10", "total_commits": 87, ... },
 *   "createdAt": "2026-07-10T09:00:00.000Z",
 *   "expiresAt": "2026-08-09T09:00:00.000Z"
 * }
 *
 * @example response 410 SNAPSHOT_EXPIRED_OR_REVOKED
 * { "error": { "code": "SNAPSHOT_EXPIRED_OR_REVOKED", "message": "This snapshot link has expired or been revoked.", "correlationId": "..." } }
 */
export async function getSnapshot(
  req:     Request,
  res:     Response,
  service: SnapshotsService,
): Promise<void> {
  const { token } = SnapshotTokenParamSchema.parse(req.params);
  const result = await service.getSnapshot(token);
  res.status(200).json(result);
}

/**
 * @openapi PATCH /api/v1/workspaces/{workspaceId}/snapshots/{snapshotId}/extend
 *
 * Extends the expiry of a snapshot. Maximum 3 extensions per snapshot.
 * The new expiry is capped at 90 days from now.
 *
 * RBAC: admin or the original creator.
 *
 * @example request
 * PATCH /api/v1/workspaces/ws-uuid/snapshots/snap-uuid/extend
 * { "additionalDays": 30 }
 *
 * @example response 200
 * { "id": "...", "expiresAt": "2026-09-08T09:00:00.000Z", "extendedCount": 1, ... }
 */
export async function extendSnapshot(
  req:     Request,
  res:     Response,
  service: SnapshotsService,
): Promise<void> {
  const { workspaceId, snapshotId } = SnapshotIdParamSchema.parse(req.params);
  const viewer = (req as unknown as { viewer: ViewerCtx }).viewer;
  requireAdminOrManager(viewer);

  const body = ExtendSnapshotRequestSchema.parse(req.body);

  // RBAC: admin always permitted; manager only if they created the snapshot.
  // Service fetches the row; controller enforces creator check after service call.
  const existing = await service['deps']['snapshotsRepo'].findById(
    snapshotId as SnapshotId,
    workspaceId as WorkspaceId,
  );
  if (!existing) {
    throw new AppError('SNAPSHOT_NOT_FOUND', {});
  }
  if (viewer.role !== 'admin' && existing.created_by_user_id !== viewer.userId) {
    throw new AppError('FORBIDDEN_ROLE', { reason: 'only the creator or an admin may extend a snapshot' });
  }

  const result = await service.extendSnapshot(
    workspaceId  as WorkspaceId,
    snapshotId   as SnapshotId,
    viewer.userId as UserId,
    body,
  );

  res.status(200).json(result);
}

/**
 * @openapi POST /api/v1/workspaces/{workspaceId}/snapshots/{snapshotId}/revoke
 *
 * Immediately revokes a snapshot — the token becomes unusable.
 * Idempotent: revoking an already-revoked snapshot returns 200.
 *
 * RBAC: admin or the original creator.
 *
 * @example response 200
 * {}
 */
export async function revokeSnapshot(
  req:     Request,
  res:     Response,
  service: SnapshotsService,
): Promise<void> {
  const { workspaceId, snapshotId } = SnapshotIdParamSchema.parse(req.params);
  const viewer = (req as unknown as { viewer: ViewerCtx }).viewer;
  requireAdminOrManager(viewer);

  // RBAC: admin always permitted; manager only if they are the creator.
  const existing = await service['deps']['snapshotsRepo'].findById(
    snapshotId as SnapshotId,
    workspaceId as WorkspaceId,
  );
  if (!existing) {
    throw new AppError('SNAPSHOT_NOT_FOUND', {});
  }
  if (viewer.role !== 'admin' && existing.created_by_user_id !== viewer.userId) {
    throw new AppError('FORBIDDEN_ROLE', { reason: 'only the creator or an admin may revoke a snapshot' });
  }

  await service.revokeSnapshot(
    workspaceId  as WorkspaceId,
    snapshotId   as SnapshotId,
    viewer.userId as UserId,
  );

  res.status(200).json({});
}

/**
 * @openapi DELETE /api/v1/workspaces/{workspaceId}/snapshots/{snapshotId}
 *
 * Hard-deletes a snapshot. The audit log entry (snapshot.created etc.) is preserved.
 * RBAC: admin only.
 *
 * @example response 200
 * {}
 */
export async function deleteSnapshot(
  req:     Request,
  res:     Response,
  service: SnapshotsService,
): Promise<void> {
  const { workspaceId, snapshotId } = SnapshotIdParamSchema.parse(req.params);
  const viewer = (req as unknown as { viewer: ViewerCtx }).viewer;
  requireAdmin(viewer);

  await service.deleteSnapshot(
    workspaceId  as WorkspaceId,
    snapshotId   as SnapshotId,
    viewer.userId as UserId,
  );

  res.status(200).json({});
}
