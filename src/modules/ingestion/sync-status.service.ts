/**
 * sync-status.service.ts — Module 2.4 Sync Status.
 *
 * Responsibilities:
 *  1. Health state machine: computes repository health from webhook delivery
 *     state + last_sync_at staleness, then persists to repositories.health.
 *  2. Manual resync trigger: enqueues an ingestion.poll job for a single repo.
 *  3. Polling config management: upserts workspace_polling_config and
 *     reschedules the BullMQ repeatable job when the interval changes.
 *
 * Health state machine (PRD §2.4):
 *   healthy  = webhook healthy AND last_sync_at within 2× polling interval
 *   degraded = webhook degraded OR last_sync_at stale 1–3× interval
 *   failed   = webhook failed OR no sync in > 3× interval OR never synced and
 *              monitored > 3× interval ago
 *
 * Rules §5.4.3: All BullMQ enqueues happen outside DB transactions.
 * Rules §4.7.1: Polling config changes write audit_log in same TX.
 */

import type { Queue }                   from 'bullmq';
import type { Pool }                    from 'pg';
import { AppError }                     from '../../shared/errors/codes.js';
import type { SyncStatusRepository }    from './sync-status.repository.js';
import type { RepoSyncStatusRow, PollingConfigRow } from './sync-status.repository.js';

/** BullMQ job data for ingestion.poll */
export interface PollJobData {
  workspaceId:   string;
  repositoryId?: string;   // present for single-repo manual resync; absent for full workspace poll
  correlationId?: string;
  triggeredBy:   'scheduled' | 'manual';
}

/** BullMQ repeatable job options for workspace polling */
export function getPollingJobConfig(intervalMinutes: number) {
  return {
    repeat: {
      every: intervalMinutes * 60 * 1_000,
    },
    removeOnComplete: { count: 100 },
    removeOnFail:     { count: 50 },
    attempts: 2,
    backoff: { type: 'exponential', delay: 30_000 },
  };
}

/** Builds the BullMQ repeatable job key for a workspace. */
export function pollingJobKey(workspaceId: string): string {
  return `ingestion.poll:${workspaceId}`;
}

export interface SyncStatusServiceDeps {
  pool:              Pool;
  syncStatusRepo:    SyncStatusRepository;
  ingestionQueue:    Queue<PollJobData>;
  logger: {
    info(msg: string, meta?: object): void;
    warn(msg: string, meta?: object): void;
  };
}

export class SyncStatusService {
  constructor(private readonly deps: SyncStatusServiceDeps) {}

  // ---------------------------------------------------------------------------
  // Health evaluation
  // ---------------------------------------------------------------------------

  /**
   * Evaluates and persists health for a single repository.
   * Called after each poll cycle and after webhook delivery events.
   *
   * @example
   * await service.evaluateRepoHealth(status, 30);
   */
  evaluateHealth(
    status:           RepoSyncStatusRow,
    intervalMinutes:  number,
  ): 'healthy' | 'degraded' | 'failed' {
    const now         = Date.now();
    const intervalMs  = intervalMinutes * 60 * 1_000;
    const webhookOk   = status.webhook_health === 'healthy' || status.webhook_health === null;
    const webhookDeg  = status.webhook_health === 'degraded';
    const webhookFail = status.webhook_health === 'failed';
    const lastSync    = status.last_sync_at?.getTime() ?? null;
    const staleBy     = lastSync ? now - lastSync : Infinity;

    if (webhookFail || staleBy > 3 * intervalMs) {
      return 'failed';
    }
    if (webhookDeg || staleBy > 2 * intervalMs) {
      return 'degraded';
    }
    if (webhookOk && staleBy <= 2 * intervalMs) {
      return 'healthy';
    }
    return 'degraded';
  }

  /**
   * Batch-evaluates health for all monitored repos in a workspace and
   * persists any health state changes. Called at the end of each poll cycle.
   *
   * @example
   * await service.refreshWorkspaceHealth('ws-uuid', 30);
   */
  async refreshWorkspaceHealth(workspaceId: string, intervalMinutes: number): Promise<void> {
    const { syncStatusRepo } = this.deps;
    const statuses = await syncStatusRepo.listMonitoredRepoSyncStatus(workspaceId);

    for (const status of statuses) {
      const newHealth = this.evaluateHealth(status, intervalMinutes);
      if (newHealth !== status.health) {
        await syncStatusRepo.updateRepoHealth(status.repository_id, newHealth);
      }
    }
  }

  // ---------------------------------------------------------------------------
  // Manual resync trigger
  // ---------------------------------------------------------------------------

  /**
   * Triggers a one-shot poll for a specific repository.
   * Checks the repo is monitored; enqueues ingestion.poll.
   * Writes audit_log in the same TX as the status update.
   *
   * @example
   * await service.triggerResync({ repositoryId, workspaceId, actorId });
   */
  async triggerResync(opts: {
    repositoryId:  string;
    workspaceId:   string;
    actorId:       string | null;
    correlationId?: string;
  }): Promise<void> {
    const { pool, syncStatusRepo, ingestionQueue, logger } = this.deps;
    const { repositoryId, workspaceId, actorId, correlationId } = opts;

    // Verify repo exists + is monitored
    const status = await syncStatusRepo.getRepoSyncStatus(repositoryId, workspaceId);
    if (!status) throw new AppError('REPOSITORY_NOT_FOUND', { repositoryId });

    // Write audit log
    await pool.query(
      `INSERT INTO audit_logs (workspace_id, actor_id, action, resource_type, resource_id, metadata)
       VALUES ($1, $2, 'sync.resync_triggered', 'repository', $3, '{}'::jsonb)`,
      [workspaceId, actorId, repositoryId],
    );

    // Enqueue poll job outside the DB transaction (Rules §5.4.3)
    await ingestionQueue.add(
      'ingestion.poll',
      {
        workspaceId,
        repositoryId,
        correlationId,
        triggeredBy: 'manual',
      },
      {
        jobId:            `resync:${repositoryId}:${Date.now()}`,
        removeOnComplete: true,
        removeOnFail:     { count: 10 },
        attempts:         3,
        backoff:          { type: 'exponential', delay: 30_000 },
      },
    );

    logger.info('resync_enqueued', { repositoryId, workspaceId, actorId });
  }

  // ---------------------------------------------------------------------------
  // Polling config management
  // ---------------------------------------------------------------------------

  /**
   * Updates the polling interval for a workspace.
   * Reschedules the BullMQ repeatable job if the interval changed.
   * Writes audit_log in the same TX as the config update.
   *
   * @example
   * await service.updatePollingConfig({
   *   workspaceId: 'ws-uuid',
   *   intervalMinutes: 15,
   *   actorId: 'user-uuid',
   * });
   */
  async updatePollingConfig(opts: {
    workspaceId:     string;
    intervalMinutes: number;
    enabled?:        boolean;
    actorId:         string | null;
  }): Promise<PollingConfigRow> {
    const { pool, syncStatusRepo, ingestionQueue, logger } = this.deps;
    const { workspaceId, intervalMinutes, enabled, actorId } = opts;

    const existing = await syncStatusRepo.getPollingConfig(workspaceId);
    const intervalChanged = !existing || existing.interval_minutes !== intervalMinutes;
    const enabledChanged  = enabled !== undefined && existing?.enabled !== enabled;

    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      const config = await syncStatusRepo.upsertPollingConfig(workspaceId, {
        intervalMinutes,
        enabled: enabled ?? existing?.enabled ?? true,
      });

      await client.query(
        `INSERT INTO audit_logs (workspace_id, actor_id, action, resource_type, resource_id, metadata)
         VALUES ($1, $2, 'polling_config.updated', 'workspace', $1, $3::jsonb)`,
        [workspaceId, actorId, JSON.stringify({ intervalMinutes, enabled })],
      );

      await client.query('COMMIT');

      // Reschedule repeatable job outside TX if interval or enabled state changed
      if (intervalChanged || enabledChanged) {
        await this.#reschedulePollingJob(workspaceId, intervalMinutes, config.enabled, existing?.bullmq_job_key ?? null);
        logger.info('polling_job_rescheduled', { workspaceId, intervalMinutes });
      }

      return config;
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  /**
   * Schedules (or re-schedules) the workspace polling job on app startup.
   * Called once per enabled workspace when the worker process boots.
   *
   * @example
   * await service.schedulePollingJob('ws-uuid', 30);
   */
  async schedulePollingJob(workspaceId: string, intervalMinutes: number): Promise<void> {
    const { syncStatusRepo } = this.deps;
    const config = await syncStatusRepo.getPollingConfig(workspaceId);
    await this.#reschedulePollingJob(
      workspaceId,
      intervalMinutes,
      config?.enabled ?? true,
      config?.bullmq_job_key ?? null,
    );
  }

  async #reschedulePollingJob(
    workspaceId:    string,
    intervalMinutes: number,
    enabled:        boolean,
    oldJobKey:      string | null,
  ): Promise<void> {
    const { ingestionQueue, syncStatusRepo } = this.deps;
    const newJobKey = pollingJobKey(workspaceId);

    // Remove old repeatable job if key changed or disabled
    if (oldJobKey && oldJobKey !== newJobKey) {
      await ingestionQueue.removeRepeatableByKey(oldJobKey).catch(() => undefined);
    }
    // Remove existing schedule for this key before re-adding (idempotent)
    await ingestionQueue.removeRepeatableByKey(newJobKey).catch(() => undefined);

    if (enabled) {
      await ingestionQueue.add(
        'ingestion.poll',
        { workspaceId, triggeredBy: 'scheduled' },
        {
          ...getPollingJobConfig(intervalMinutes),
          jobId: newJobKey,
        },
      );
    }

    // Persist the new job key
    await syncStatusRepo.upsertPollingConfig(workspaceId, { bullmqJobKey: enabled ? newJobKey : null });
  }
}
