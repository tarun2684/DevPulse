/**
 * StorageStatsController — route handlers for PRD §2.7 storage admin API.
 *
 * Route map (all under /api/v1):
 *   GET    /workspaces/:wsId/storage-stats        getStorageStats  (admin)
 *   GET    /workspaces/:wsId/retention-jobs        listRetentionJobs (admin)
 *   POST   /workspaces/:wsId/retention/trigger     triggerRetention  (admin)
 *
 * No ConsentGuard — aggregate system stats, no individual developer data.
 */

import { z }                             from 'zod';
import { AppError, buildErrorEnvelope }  from '../../shared/errors/codes.js';
import type { Request, Response }        from '../http/types.js';
import type { StorageStatsService }      from './storage-stats.service.js';
import type { WorkspaceId, UserId }      from '../../shared/types/branded.js';
import { ListRetentionJobsQuerySchema }  from './storage.schemas.js';

const WorkspaceIdParam = z.object({ workspaceId: z.string().uuid() });

// ---------------------------------------------------------------------------
// GET /workspaces/:wsId/storage-stats
// ---------------------------------------------------------------------------

/**
 * @openapi GET /api/v1/workspaces/{workspaceId}/storage-stats
 * Returns raw event counts, active partition list, retention settings, and
 * the last retention run status for the workspace.
 *
 * @example
 * GET /api/v1/workspaces/ws-uuid/storage-stats
 * → {
 *     "workspace_id": "...",
 *     "retention_months": 12,
 *     "raw_event_count": 847234,
 *     "partition_count": 14,
 *     "partitions": [{ "partition_name": "raw_events_2025_06", ... }],
 *     ...
 *   }
 */
export async function getStorageStats(req: Request, res: Response, service: StorageStatsService): Promise<void> {
  const { workspaceId } = WorkspaceIdParam.parse(req.params);
  const result = await service.getStorageStats(workspaceId as WorkspaceId);
  res.status(200).json(result);
}

// ---------------------------------------------------------------------------
// GET /workspaces/:wsId/retention-jobs
// ---------------------------------------------------------------------------

/**
 * @openapi GET /api/v1/workspaces/{workspaceId}/retention-jobs
 * Lists retention enforcement job history for the workspace.
 * Optionally includes partition_create/drop operations.
 *
 * @example
 * GET /api/v1/workspaces/ws-uuid/retention-jobs?include_partition_ops=false
 */
export async function listRetentionJobs(req: Request, res: Response, service: StorageStatsService): Promise<void> {
  const { workspaceId } = WorkspaceIdParam.parse(req.params);
  const query = ListRetentionJobsQuerySchema.parse(req.query);
  const result = await service.listRetentionJobs(
    workspaceId as WorkspaceId,
    query.include_partition_ops === 'true',
    query.page_size,
  );
  res.status(200).json(result);
}

// ---------------------------------------------------------------------------
// POST /workspaces/:wsId/retention/trigger
// ---------------------------------------------------------------------------

/**
 * @openapi POST /api/v1/workspaces/{workspaceId}/retention/trigger
 * Immediately enqueues a retention enforcement run for the workspace.
 * Returns 409 RETENTION_JOB_RUNNING if a run is already in progress.
 *
 * @example
 * POST /api/v1/workspaces/ws-uuid/retention/trigger
 * → { "job_id": "...", "status": "queued", "message": "Retention job queued." }
 */
export async function triggerRetention(req: Request, res: Response, service: StorageStatsService): Promise<void> {
  const { workspaceId } = WorkspaceIdParam.parse(req.params);
  const actorUserId     = req.user.userId as UserId;
  const { jobId } = await service.triggerRetention(workspaceId as WorkspaceId, actorUserId);
  res.status(202).json({ job_id: jobId, status: 'queued', message: 'Retention job queued.' });
}

// ---------------------------------------------------------------------------
// Error handler
// ---------------------------------------------------------------------------

export function storageErrorHandler(err: unknown, req: Request, res: Response): void {
  const cid = (req.headers?.['x-correlation-id'] as string) ?? 'unknown';
  if (err instanceof AppError) { res.status(err.status).json(buildErrorEnvelope(err, cid)); return; }
  if (err instanceof z.ZodError) { res.status(400).json(buildErrorEnvelope(new AppError('VALIDATION_ERROR', { issues: err.issues }), cid)); return; }
  res.status(500).json(buildErrorEnvelope(new AppError('INTERNAL_ERROR'), cid));
}
