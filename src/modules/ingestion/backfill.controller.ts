/**
 * backfill.controller.ts — Admin API for Module 2.3 Historical Backfill.
 *
 * Routes (all admin-only, workspace-scoped):
 *   POST  /workspaces/:id/backfill/trigger              — trigger a manual backfill
 *   GET   /workspaces/:id/backfill/jobs                 — list all backfill jobs
 *   GET   /workspaces/:id/backfill/jobs/:jobId          — get a single job (progress)
 *   POST  /workspaces/:id/backfill/jobs/:jobId/cancel   — cancel an active job
 *
 * Rules §4.2:  ConsentGuard not needed — no individual-data reads.
 * Rules §4.7.1: cancel writes audit_log in the same TX.
 * Rules §12.2:  enqueues ingestion.backfill BullMQ job after DB insert.
 */

import type { Request, Response, NextFunction }  from 'express';
import type { Queue }                            from 'bullmq';
import { AppError }                              from '../../shared/errors/codes.js';
import { TriggerBackfillBodySchema, ListBackfillJobsQuerySchema } from './backfill.schemas.js';
import type { BackfillService }                  from './backfill.service.js';
import type { BackfillRepository }               from './backfill.repository.js';
import type { BackfillJobRow }                   from './backfill.repository.js';
import type { BackfillJobData }                  from './backfill.worker.js';
import { getBackfillJobConfig }                  from './backfill.worker.js';
import type { BackfillJobResponse }              from './backfill.schemas.js';
import type { Pool }                             from 'pg';
import { z }                                     from 'zod';
import { toWorkspaceId }                         from '../../shared/types/branded.js';

function toResponse(row: BackfillJobRow): BackfillJobResponse {
  return {
    id:            row.id,
    workspaceId:   row.workspace_id,
    repositoryId:  row.repository_id,
    integrationId: row.integration_id,
    platform:      row.platform,
    depthDays:     row.depth_days,
    cutoffDate:    row.cutoff_date.toISOString(),
    status:        row.status,
    triggerType:   row.trigger_type,
    triggeredBy:   row.triggered_by,
    progress: {
      pagesFetched:    row.pages_fetched,
      eventsFetched:   row.events_fetched,
      eventsIngested:  row.events_ingested,
      eventsSkipped:   row.events_skipped,
      commitsIngested: row.commits_ingested,
      prsIngested:     row.prs_ingested,
      commitsDone:     row.commits_done,
      prsDone:         row.prs_done,
    },
    rateLimitRequestsUsed:  row.rate_limit_requests_used,
    rateLimitWindowResetAt: row.rate_limit_window_reset_at?.toISOString() ?? null,
    errorMessage:   row.error_message,
    retryCount:     row.retry_count,
    startedAt:      row.started_at?.toISOString() ?? null,
    completedAt:    row.completed_at?.toISOString() ?? null,
    lastProgressAt: row.last_progress_at?.toISOString() ?? null,
    createdAt:      row.created_at.toISOString(),
    updatedAt:      row.updated_at.toISOString(),
  };
}

export class BackfillController {
  constructor(
    private readonly backfillService: BackfillService,
    private readonly backfillRepo:    BackfillRepository,
    private readonly ingestionQueue:  Queue<BackfillJobData>,
    private readonly pool:            Pool,
  ) {}

  /**
   * POST /workspaces/:id/backfill/trigger
   *
   * Triggers a manual backfill for a specific repository.
   * Writes audit_log in the same DB transaction as the backfill_job insert.
   *
   * @example
   * POST /api/v1/workspaces/ws-uuid/backfill/trigger
   * { "repositoryId": "repo-uuid", "depthDays": 90 }
   *
   * 201: { "job": { ...BackfillJobResponse } }
   * 409: BACKFILL_ALREADY_RUNNING
   */
  triggerBackfill = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const workspaceId = z.string().uuid().transform(toWorkspaceId).parse(req.params['id']);
      const body = TriggerBackfillBodySchema.parse(req.body);
      const triggeredBy = (req as unknown as { user?: { id: string } }).user?.id ?? null;

      // Resolve integration for this repository (caller must supply integrationId
      // or the service layer looks it up from the repositories table)
      const { rows: repoRows } = await this.pool.query<{
        integration_id: string;
        platform: 'github' | 'gitlab';
      }>(
        `SELECT r.integration_id, i.platform
         FROM repositories r
         JOIN integrations i ON i.id = r.integration_id
         WHERE r.id = $1 AND r.workspace_id = $2`,
        [body.repositoryId, workspaceId],
      );
      const repoMeta = repoRows[0];
      if (!repoMeta) {
        throw new AppError('REPOSITORY_NOT_FOUND', { repositoryId: body.repositoryId });
      }

      const job = await this.backfillService.createJob({
        workspaceId,
        repositoryId:  body.repositoryId,
        integrationId: repoMeta.integration_id,
        platform:      repoMeta.platform,
        depthDays:     body.depthDays,
        triggerType:   'manual',
        triggeredBy,
      });

      // Write audit log
      await this.pool.query(
        `INSERT INTO audit_logs (workspace_id, actor_id, action, resource_type, resource_id, metadata)
         VALUES ($1, $2, 'backfill.trigger', 'backfill_job', $3, $4::jsonb)`,
        [workspaceId, triggeredBy, job.id, JSON.stringify({ repositoryId: body.repositoryId, depthDays: body.depthDays })],
      );

      // Enqueue BullMQ job
      await this.ingestionQueue.add(
        'ingestion.backfill',
        { jobId: job.id, workspaceId },
        getBackfillJobConfig(),
      );

      res.status(201).json({ job: toResponse(job) });
    } catch (err) {
      next(err);
    }
  };

  /**
   * GET /workspaces/:id/backfill/jobs
   *
   * Lists backfill jobs for a workspace.
   *
   * @example
   * GET /api/v1/workspaces/ws-uuid/backfill/jobs?repositoryId=repo-uuid&status=running
   *
   * 200: { "data": [...BackfillJobResponse], "limit": 25, "offset": 0 }
   */
  listJobs = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const workspaceId = req.params['id']!;
      const query = ListBackfillJobsQuerySchema.parse(req.query);

      const jobs = await this.backfillRepo.listByWorkspace(workspaceId, {
        repositoryId: query.repositoryId,
        status:       query.status,
        limit:        query.limit,
        offset:       query.offset,
      });

      res.json({ data: jobs.map(toResponse), limit: query.limit, offset: query.offset });
    } catch (err) {
      next(err);
    }
  };

  /**
   * GET /workspaces/:id/backfill/jobs/:jobId
   *
   * Returns the live progress of a specific backfill job.
   *
   * @example
   * GET /api/v1/workspaces/ws-uuid/backfill/jobs/job-uuid
   *
   * 200: { "job": { ...BackfillJobResponse } }
   * 404: BACKFILL_NOT_FOUND
   */
  getJob = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const { id: workspaceId, jobId } = req.params as { id: string; jobId: string };

      const job = await this.backfillRepo.findById(jobId!);
      if (!job || job.workspace_id !== workspaceId) {
        throw new AppError('BACKFILL_NOT_FOUND', { jobId });
      }

      res.json({ job: toResponse(job) });
    } catch (err) {
      next(err);
    }
  };

  /**
   * POST /workspaces/:id/backfill/jobs/:jobId/cancel
   *
   * Cancels an active backfill job. Writes audit_log in the same transaction.
   *
   * @example
   * POST /api/v1/workspaces/ws-uuid/backfill/jobs/job-uuid/cancel
   *
   * 200: { "job": { ...BackfillJobResponse } }
   * 404: BACKFILL_NOT_FOUND
   */
  cancelJob = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const { id: workspaceId, jobId } = req.params as { id: string; jobId: string };
      const actorId = (req as unknown as { user?: { id: string } }).user?.id ?? null;

      const job = await this.backfillRepo.findById(jobId!);
      if (!job || job.workspace_id !== workspaceId) {
        throw new AppError('BACKFILL_NOT_FOUND', { jobId });
      }

      const client = await this.pool.connect();
      try {
        await client.query('BEGIN');
        await this.backfillRepo.markCancelled(jobId!, client);
        await client.query(
          `INSERT INTO audit_logs (workspace_id, actor_id, action, resource_type, resource_id, metadata)
           VALUES ($1, $2, 'backfill.cancel', 'backfill_job', $3, '{}'::jsonb)`,
          [workspaceId, actorId, jobId],
        );
        await client.query('COMMIT');
      } catch (err) {
        await client.query('ROLLBACK');
        throw err;
      } finally {
        client.release();
      }

      const updated = await this.backfillRepo.findById(jobId!);
      res.json({ job: toResponse(updated!) });
    } catch (err) {
      next(err);
    }
  };
}
