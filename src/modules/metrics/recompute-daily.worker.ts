/**
 * recompute-daily.worker.ts — BullMQ worker for metrics.recompute_daily (PRD §3.2).
 *
 * Triggered by normalization.service.ts after each commit / PR / review /
 * comment row is persisted. Recomputes the full (membership, date) daily
 * aggregate from source tables and UPSERTs it — idempotent by construction
 * (Rules §5.2.5): replaying the same job overwrites with freshly computed
 * totals, it never double-counts.
 *
 * Computed for ALL developers regardless of consent state — this worker
 * does not consult ConsentGuard. Visibility is enforced exclusively at
 * read time by the metrics read-API controller (Rules §4.10.1 governs
 * exposure, not internal compute).
 */

import type { Job, Queue } from 'bullmq';
import type { DevDailyAggregatesRepository } from './dev-daily-aggregates.repository.js';
import type { WorkspaceId, MembershipId } from '../../shared/types/branded.js';
import { recomputeScoreJobId } from './recompute-score.worker.js';
import type { RecomputeScoreJobData } from './recompute-score.worker.js';

export interface RecomputeDailyJobData {
  workspaceId:    string;
  membershipId:   string;
  /** Workspace-local calendar date to recompute, 'YYYY-MM-DD'. */
  date:           string;
  correlationId?: string;
}

export interface RecomputeDailyWorkerDeps {
  aggregatesRepo: DevDailyAggregatesRepository;
  /**
   * Resolves the IANA timezone for a workspace — same resolver the
   * normalization pipeline uses to precompute `occurred_local_date`,
   * so PR/review/comment timestamps bucket onto the identical local-day grid.
   */
  getWorkspaceTimezone: (workspaceId: WorkspaceId) => Promise<string>;
  /** BullMQ queue for dispatching downstream score recompute jobs. */
  metricsQueue: Queue;
  logger: {
    info:  (m: string, ctx?: object) => void;
    warn:  (m: string, ctx?: object) => void;
    error: (m: string, ctx?: object) => void;
  };
}

/** BullMQ job config for metrics.recompute_daily */
export function getRecomputeDailyJobConfig() {
  return {
    attempts: 5,
    backoff: {
      type:  'exponential',
      delay: 5_000, // 5 s → 10 s → 20 s → 40 s → 80 s
    },
    removeOnComplete: { count: 500 },
    removeOnFail:     { count: 200 },
  };
}

/** Factory returns the BullMQ processor function. */
export function createRecomputeDailyHandler(deps: RecomputeDailyWorkerDeps) {
  const { aggregatesRepo, getWorkspaceTimezone, metricsQueue, logger } = deps;

  return async (job: Job<RecomputeDailyJobData>): Promise<void> => {
    const { workspaceId, membershipId, date, correlationId } = job.data;
    const ctx = { workspaceId, membershipId, date, correlationId, attempt: job.attemptsMade };

    logger.info('metrics.recompute_daily: starting', ctx);

    const timezone = await getWorkspaceTimezone(workspaceId as WorkspaceId);

    const row = await aggregatesRepo.recompute({
      workspaceId:  workspaceId as WorkspaceId,
      membershipId: membershipId as MembershipId,
      date,
      timezone,
    });

    logger.info('metrics.recompute_daily: complete', {
      ...ctx,
      totalCommits: row.total_commits,
      prsOpened:    row.prs_opened,
      prsMerged:    row.prs_merged,
    });

    // Dispatch Module 3.6 score recompute job after each daily aggregate upsert.
    // Stable job ID deduplicates concurrent triggers for the same (membership, date).
    const scoreJobData: RecomputeScoreJobData = {
      workspaceId:  workspaceId as WorkspaceId,
      membershipId: membershipId as MembershipId,
      date,
      timezone,
    };
    await metricsQueue.add('metrics.recompute_score', scoreJobData, {
      jobId:    recomputeScoreJobId(membershipId as MembershipId, date),
      attempts: 3,
      backoff:  { type: 'exponential', delay: 5_000 },
      removeOnComplete: { count: 500 },
      removeOnFail:     { count: 200 },
    });
  };
}

/**
 * Builds the deterministic BullMQ job ID for a (membership, date) recompute.
 * Using a stable ID lets BullMQ de-duplicate bursts of triggers for the same
 * day (e.g. five commits pushed in one batch) into a single queued job —
 * Rules §5.2.5 "collapse redundant triggers, don't rely on retries alone".
 *
 * @example
 * const jobId = buildRecomputeDailyJobId('mem-uuid', '2026-06-03');
 * // 'metrics.recompute_daily:mem-uuid:2026-06-03'
 */
export function buildRecomputeDailyJobId(membershipId: string, date: string): string {
  return `metrics.recompute_daily:${membershipId}:${date}`;
}
