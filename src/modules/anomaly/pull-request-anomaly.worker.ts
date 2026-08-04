/**
 * pull-request-anomaly.worker.ts — BullMQ job for Module 8.3 pr_stale.
 *
 * Unlike 8.1 (anomaly.inactivity) and 8.4 (anomaly.project_scan), which are
 * per-workspace self-rescheduling delayed jobs tied to each workspace's
 * local daily_report_time, pr_stale is explicitly specified as a single
 * GLOBAL HOURLY scan (PRD §8.3: "anomaly.pr_stale BullMQ hourly job
 * scanning pull_requests" — no per-workspace local-time framing). A fixed
 * `repeat.every: 1 hour` BullMQ repeatable job is the correct primitive
 * here (Rules §12.10 — BullMQ repeatable jobs are the sanctioned
 * replacement for system cron; this is not a case where a specific
 * workspace-local wall-clock time matters, so there is no DST/holiday
 * resolution to redo every run, unlike the daily-trigger pattern).
 *
 * One job execution iterates every active workspace and calls
 * PullRequestAnomalyService.checkStalePullRequests with that workspace's
 * own anomaly_rules.pr_stale_hours threshold and timezone (for the
 * per-author notification's quiet-hours check) — one workspace's failure
 * does not abort the scan for the rest (Rules §8.4.6).
 */

import type { Job, Queue } from 'bullmq';
import type { PullRequestAnomalyService } from './pull-request-anomaly.service.js';
import type { AnomalyRepository } from './anomaly.repository.js';
import type { WorkspacesRepository } from '../workspaces/workspaces.repository.js';
import type { WorkspaceId } from '../../shared/types/branded.js';
import type { PlanResolver } from '../../shared/billing/plan-limits.js';
import { getCapabilities } from '../billing/plans.js';

export interface PrStaleJobData {
  correlationId?: string;
}

export interface PullRequestAnomalyWorkerDeps {
  prAnomalyService: PullRequestAnomalyService;
  anomalyRepo:       AnomalyRepository;
  workspacesRepo:    WorkspacesRepository;
  planResolver:      PlanResolver;
  logger: {
    info:  (m: string, ctx?: object) => void;
    error: (m: string, ctx?: object) => void;
  };
}

const DEFAULT_PR_STALE_HOURS = 72;

/** BullMQ repeatable job options for anomaly.pr_stale — fires hourly (Rules §12.10). */
export function getPrStaleJobConfig() {
  return {
    repeat: { every: 60 * 60 * 1_000 }, // 1 hour
    attempts: 3,
    backoff: { type: 'exponential', delay: 10_000 },
    removeOnComplete: { count: 100 },
    removeOnFail:     { count: 50 },
  };
}

/** Deterministic repeatable-job key — collapses duplicate schedule registrations (Rules §12.8). */
export const PR_STALE_JOB_KEY = 'anomaly.pr_stale';

/**
 * Registers (or re-registers) the global anomaly.pr_stale hourly repeatable
 * job. Idempotent — removes any existing schedule under the same key
 * before re-adding.
 *
 * @example
 * await schedulePrStaleJob(queue);
 */
export async function schedulePrStaleJob(queue: Queue<PrStaleJobData>): Promise<void> {
  await queue.removeRepeatableByKey(PR_STALE_JOB_KEY).catch(() => undefined);
  await queue.add('anomaly.pr_stale', {}, getPrStaleJobConfig());
}

/** Factory returns the BullMQ processor for anomaly.pr_stale. */
export function createPrStaleHandler(deps: PullRequestAnomalyWorkerDeps) {
  const { prAnomalyService, anomalyRepo, workspacesRepo, planResolver, logger } = deps;

  return async (job: Job<PrStaleJobData>): Promise<void> => {
    const { correlationId } = job.data;
    const ctx = { correlationId, attempt: job.attemptsMade };

    const workspaces = await workspacesRepo.listActive();
    logger.info('anomaly.pr_stale: starting', { ...ctx, workspaceCount: workspaces.length });

    let totalFlagged = 0;
    for (const ws of workspaces) {
      try {
        const plan = await planResolver.resolvePlan(ws.id as WorkspaceId);
        if (getCapabilities(plan).anomalyDetection === 'none') {
          logger.info('anomaly.pr_stale: anomaly detection not in plan, skipping workspace', { ...ctx, workspaceId: ws.id, plan });
          continue;
        }

        const rules = await anomalyRepo.getRules(ws.id as WorkspaceId);
        const staleHours = rules?.pr_stale_hours ?? DEFAULT_PR_STALE_HOURS;

        const results = await prAnomalyService.checkStalePullRequests(ws.id as WorkspaceId, staleHours, ws.timezone);
        totalFlagged += results.filter((r) => r.flagged).length;
      } catch (err) {
        // Rules §8.4.6 — one workspace's failure must not abort the scan
        // for the rest of the workspaces in this run.
        logger.error('anomaly.pr_stale: workspace_failed', {
          ...ctx, workspaceId: ws.id,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }

    logger.info('anomaly.pr_stale: complete', { ...ctx, workspaceCount: workspaces.length, totalFlagged });
  };
}
