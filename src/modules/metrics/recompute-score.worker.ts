/**
 * recompute-score.worker.ts — Module 3.6 BullMQ worker.
 *
 * Queue:  metrics
 * Job:    metrics.recompute_score
 * Trigger: dispatched by recompute-daily.worker.ts after each daily aggregate
 *          upsert; stable job ID = metrics.recompute_score:<membershipId>:<date>
 *          deduplicates concurrent dispatches.
 *
 * Idempotent on (membership_id, date) — replaying the same job
 * overwrites the row cleanly (Rules §5.2.5).
 *
 * ConsentGuard: NOT applied here — compute is for all developers regardless of
 * consent state (compute/read split, Rules §4.10.1). Visibility rules are
 * enforced exclusively in commit-context-score.controller.ts.
 */

import type { Job } from 'bullmq';
import type { DatabaseClient } from '../../shared/db/types.js';
import type { WorkspaceId, MembershipId } from '../../shared/types/branded.js';
import { CommitContextScoreService } from './commit-context-score.service.js';
import { CommitContextScoreRepository } from './commit-context-score.repository.js';
import { MessageQualityService } from './message-quality.service.js';
import type { LLMProvider } from '../ai/llm-provider.interface.js';

export interface RecomputeScoreJobData {
  workspaceId:  WorkspaceId;
  membershipId: MembershipId;
  date:         string; // 'YYYY-MM-DD'
  timezone:     string;
}

export function createRecomputeScoreHandler(
  db:          DatabaseClient,
  llmProvider: LLMProvider,
) {
  const scoreRepo = new CommitContextScoreRepository(db);
  const mqService  = new MessageQualityService(llmProvider, db);
  const scoreService = new CommitContextScoreService(scoreRepo, mqService);

  return async function handleRecomputeScore(
    job: Job<RecomputeScoreJobData>,
  ): Promise<void> {
    const { workspaceId, membershipId, date, timezone } = job.data;

    const client = db; // no per-job transaction needed — upsert is idempotent

    const { skipped } = await scoreService.recompute(
      { workspaceId, membershipId, date, timezone },
      client,
    );

    if (skipped) {
      await job.log(
        `Skipped (active_days < 3) — membershipId=${membershipId} date=${date}`,
      );
    }
  };
}

/**
 * Returns a stable BullMQ job ID that deduplicates concurrent dispatches for
 * the same (membershipId, date) combination.
 *
 * @example
 * const id = recomputeScoreJobId(membershipId, '2026-06-08');
 */
export function recomputeScoreJobId(
  membershipId: MembershipId,
  date:         string,
): string {
  return `metrics.recompute_score:${membershipId}:${date}`;
}
