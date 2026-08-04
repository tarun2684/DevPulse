/**
 * sync-status.controller.ts — Admin API for Module 2.4 Sync Status.
 *
 * Routes (all admin-only, workspace-scoped):
 *   GET   /workspaces/:id/repositories/:repoId/sync-status   — health + last_sync_at + recent errors
 *   POST  /workspaces/:id/repositories/:repoId/resync         — manual resync trigger
 *   GET   /workspaces/:id/sync-errors                         — workspace-level error log
 *   GET   /workspaces/:id/polling-config                      — view current polling config
 *   PATCH /workspaces/:id/polling-config                      — update polling interval
 *
 * Rules §4.2:  ConsentGuard not needed — sync data is workspace-level, not individual-data.
 * Rules §4.7.1: Polling config changes write audit_log in the same TX (done in service).
 * Rules §8.1.5: Responses serialised through schemas — no over-sharing.
 */

import type { Request, Response, NextFunction } from 'express';
import { AppError }                              from '../../shared/errors/codes.js';
import {
  UpdatePollingConfigBodySchema,
  ListSyncErrorsQuerySchema,
} from './sync-status.schemas.js';
import type { SyncStatusService }   from './sync-status.service.js';
import type { SyncStatusRepository } from './sync-status.repository.js';
import type { SyncErrorRow, RepoSyncStatusRow, PollingConfigRow } from './sync-status.repository.js';
import type {
  RepoSyncStatusResponse,
  SyncErrorResponse,
  PollingConfigResponse,
} from './sync-status.schemas.js';

function toRepoSyncStatusResponse(row: RepoSyncStatusRow): RepoSyncStatusResponse {
  return {
    repositoryId:    row.repository_id,
    workspaceId:     row.workspace_id,
    name:            row.name,
    platform:        row.platform as 'github' | 'gitlab',
    health:          row.health,
    lastSyncAt:      row.last_sync_at?.toISOString() ?? null,
    webhookHealth:   row.webhook_health ?? null,
    webhookFailures: row.webhook_failures ?? 0,
    lastDeliveryAt:  row.last_delivery_at?.toISOString() ?? null,
  };
}

function toSyncErrorResponse(row: SyncErrorRow): SyncErrorResponse {
  return {
    id:             row.id.toString(),
    workspaceId:    row.workspace_id,
    repositoryId:   row.repository_id,
    errorType:      row.error_type,
    eventType:      row.event_type,
    failureReason:  row.failure_reason,
    retryCount:     row.retry_count,
    platformStatus: row.platform_status,
    correlationId:  row.correlation_id,
    createdAt:      row.created_at.toISOString(),
  };
}

function toPollingConfigResponse(row: PollingConfigRow): PollingConfigResponse {
  return {
    workspaceId:        row.workspace_id,
    intervalMinutes:    row.interval_minutes,
    enabled:            row.enabled,
    lastPolledAt:       row.last_polled_at?.toISOString() ?? null,
    lastDataReceivedAt: row.last_data_received_at?.toISOString() ?? null,
    updatedAt:          row.updated_at.toISOString(),
  };
}

export class SyncStatusController {
  constructor(
    private readonly syncStatusService: SyncStatusService,
    private readonly syncStatusRepo:    SyncStatusRepository,
  ) {}

  /**
   * GET /workspaces/:id/repositories/:repoId/sync-status
   *
   * Returns the health badge, last_sync_at, webhook delivery health, and
   * a capped list of recent sync errors for a specific repository.
   *
   * @example
   * GET /api/v1/workspaces/ws-uuid/repositories/repo-uuid/sync-status
   *
   * 200: { "status": { health, lastSyncAt, webhookHealth, ... }, "recentErrors": [...] }
   * 404: REPOSITORY_NOT_FOUND
   */
  getRepoSyncStatus = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const { id: workspaceId, repoId } = req.params as { id: string; repoId: string };

      const status = await this.syncStatusRepo.getRepoSyncStatus(repoId!, workspaceId);
      if (!status) throw new AppError('REPOSITORY_NOT_FOUND', { repositoryId: repoId });

      const recentErrors = await this.syncStatusRepo.listSyncErrors(workspaceId, {
        repositoryId: repoId,
        limit: 10,
      });

      res.json({
        status: toRepoSyncStatusResponse(status),
        recentErrors: recentErrors.map(toSyncErrorResponse),
      });
    } catch (err) {
      next(err);
    }
  };

  /**
   * POST /workspaces/:id/repositories/:repoId/resync
   *
   * Triggers a one-shot background poll for a single repository.
   * Writes audit_log in the same TX (done in service).
   *
   * @example
   * POST /api/v1/workspaces/ws-uuid/repositories/repo-uuid/resync
   *
   * 202: { "message": "Resync enqueued." }
   * 404: REPOSITORY_NOT_FOUND
   */
  triggerResync = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const { id: workspaceId, repoId } = req.params as { id: string; repoId: string };
      const actorId = (req as unknown as { user?: { id: string } }).user?.id ?? null;
      const correlationId = req.headers['x-correlation-id'] as string | undefined;

      await this.syncStatusService.triggerResync({
        repositoryId: repoId!,
        workspaceId,
        actorId,
        correlationId,
      });

      res.status(202).json({ message: 'Resync enqueued.' });
    } catch (err) {
      next(err);
    }
  };

  /**
   * GET /workspaces/:id/sync-errors
   *
   * Lists sync errors for a workspace, most recent first.
   * Filterable by repositoryId and errorType.
   *
   * @example
   * GET /api/v1/workspaces/ws-uuid/sync-errors?errorType=poll_failed&limit=50
   *
   * 200: { "data": [...SyncErrorResponse], "limit": 50, "offset": 0 }
   */
  listSyncErrors = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const workspaceId = req.params['id']!;
      const query = ListSyncErrorsQuerySchema.parse(req.query);

      const errors = await this.syncStatusRepo.listSyncErrors(workspaceId, {
        repositoryId: query.repositoryId,
        errorType:    query.errorType,
        limit:        query.limit,
        offset:       query.offset,
      });

      res.json({
        data:   errors.map(toSyncErrorResponse),
        limit:  query.limit,
        offset: query.offset,
      });
    } catch (err) {
      next(err);
    }
  };

  /**
   * GET /workspaces/:id/polling-config
   *
   * Returns the current polling config for a workspace.
   * Returns defaults if the config row hasn't been created yet.
   *
   * @example
   * GET /api/v1/workspaces/ws-uuid/polling-config
   *
   * 200: { "config": { intervalMinutes, enabled, lastPolledAt, ... } }
   */
  getPollingConfig = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const workspaceId = req.params['id']!;

      const config = await this.syncStatusRepo.getPollingConfig(workspaceId);

      // Return defaults if not yet configured
      if (!config) {
        res.json({
          config: {
            workspaceId,
            intervalMinutes:    30,
            enabled:            true,
            lastPolledAt:       null,
            lastDataReceivedAt: null,
            updatedAt:          new Date().toISOString(),
          } satisfies PollingConfigResponse,
        });
        return;
      }

      res.json({ config: toPollingConfigResponse(config) });
    } catch (err) {
      next(err);
    }
  };

  /**
   * PATCH /workspaces/:id/polling-config
   *
   * Updates the polling interval and/or enabled state for a workspace.
   * Reschedules the BullMQ repeatable job if the interval changes.
   * Writes audit_log in the same TX (handled by service).
   *
   * @example
   * PATCH /api/v1/workspaces/ws-uuid/polling-config
   * { "intervalMinutes": 15, "enabled": true }
   *
   * 200: { "config": { ...PollingConfigResponse } }
   * 400: VALIDATION_ERROR (interval out of range)
   */
  updatePollingConfig = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const workspaceId = req.params['id']!;
      const body = UpdatePollingConfigBodySchema.parse(req.body);
      const actorId = (req as unknown as { user?: { id: string } }).user?.id ?? null;

      const config = await this.syncStatusService.updatePollingConfig({
        workspaceId,
        intervalMinutes: body.intervalMinutes,
        enabled:         body.enabled,
        actorId,
      });

      res.json({ config: toPollingConfigResponse(config) });
    } catch (err) {
      next(err);
    }
  };
}
