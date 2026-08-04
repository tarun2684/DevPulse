/**
 * commit-context-score.service.ts — Module 3.6 orchestration layer.
 *
 * Computes the five sub-scores and composite for a developer on a given date,
 * then writes the result to commit_context_scores via the repository.
 *
 * Sub-score formulae:
 *
 *   CONSISTENCY (0..100)
 *     Regularity of daily commit cadence. Rewarded when contributions are
 *     spread evenly across the 14-day window; penalised for burst-then-silence.
 *     Method: normalised coefficient of variation (CV = stddev / mean) of
 *     per-day commit counts. score = CLAMP(100 * (1 - CV / 2), 0, 100).
 *     CV capped at 2 so the score never goes below 0. Days with 0 commits
 *     are included in the window (14 values total).
 *
 *   DEPTH (0..100)
 *     Inverted-U on average lines-per-commit over the window.
 *       ≤5      → 10   (trivial / noise)
 *       50-300  → 100  (sweet spot — peak scoring range)
 *       ≥1000   → 10   (oversized / untestable)
 *     Interpolated linearly in the ramp zones:
 *       5..50   → 10..100
 *       300..1000 → 100..10
 *
 *   MESSAGE_QUALITY (0..100)
 *     Average AI-assessed quality across all commits in the window, computed
 *     by MessageQualityService (cache → AI → heuristic fallback).
 *
 *   REVIEW_PARTICIPATION (0..100)
 *     = CLAMP(reviews_given / MAX(prs_authored, 1), 0, 1) * 100
 *     Capped at 100 — reviewing more PRs than you authored is still max.
 *
 *   SPREAD (0..100)
 *     = CLAMP(files_touched / (total_commits * 5), 0, 1) * 100
 *     Rewards breadth. 5 files/commit is treated as near-maximum expected
 *     spread. Developers touching wide file sets score near 100.
 *
 * COMPOSITE = Σ (sub_score * weight)  where weights come from score_weights.
 *
 * If active_days_in_window < 3, returns NULL for score and all sub-scores
 * (not enough signal — PRD §4.2).
 *
 * AI outage is transparent to callers: MessageQualityService guarantees a
 * result via heuristic fallback; the flag is propagated in the stored row.
 */

import type { DatabaseClient } from '../../shared/db/types.js';
import type { WorkspaceId, MembershipId } from '../../shared/types/branded.js';
import {
  CommitContextScoreRepository,
  type CommitContextScoreRow,
  type ScoreWeightsRow,
} from './commit-context-score.repository.js';
import { MessageQualityService } from './message-quality.service.js';

export interface RecomputeScoreInput {
  workspaceId:  WorkspaceId;
  membershipId: MembershipId;
  date:         string;
  timezone:     string;
}

export interface RecomputeScoreResult {
  row:     CommitContextScoreRow;
  skipped: boolean; // true when active_days < 3
}

const MIN_ACTIVE_DAYS = 3;

export class CommitContextScoreService {
  constructor(
    private readonly scoreRepo: CommitContextScoreRepository,
    private readonly mqService: MessageQualityService,
  ) {}

  /**
   * Computes and stores the commit context score for (membershipId, date).
   * Idempotent — replaying for the same key overwrites the previous row.
   *
   * @example
   * const result = await svc.recompute({ workspaceId, membershipId, date: '2026-06-08', timezone: 'UTC' }, tx);
   */
  async recompute(
    input:  RecomputeScoreInput,
    client: DatabaseClient,
  ): Promise<RecomputeScoreResult> {
    const weights = await this.scoreRepo.getWeights(input.workspaceId, client);

    const windowAgg = await this.scoreRepo.getWindowAggregates(
      input.workspaceId, input.membershipId, input.date, client,
    );

    // Not enough signal
    if (windowAgg.activeDays < MIN_ACTIVE_DAYS) {
      const row = await this.scoreRepo.upsertScore({
        workspaceId:               input.workspaceId,
        membershipId:              input.membershipId,
        date:                      input.date,
        score:                     null,
        consistency:               null,
        depth:                     null,
        messageQuality:            null,
        reviewParticipation:       null,
        spread:                    null,
        activeDaysInWindow:        windowAgg.activeDays,
        weightsUsed:               weights,
        trend7d:                   null,
        trend30d:                  null,
        messageQualityIsHeuristic: false,
      }, client);
      return { row, skipped: true };
    }

    // Sub-score: consistency
    const consistency = computeConsistency(windowAgg.dailyCommitCounts);

    // Sub-score: depth
    const depthInputs = await this.scoreRepo.getWindowCommitDepths(
      input.workspaceId, input.membershipId, input.date, input.timezone, client,
    );
    const depth = computeDepth(depthInputs.map(d => d.linesChanged));

    // Sub-score: message quality (AI + heuristic fallback)
    const msgInputs = await this.scoreRepo.getWindowCommitMessages(
      input.workspaceId, input.membershipId, input.date, input.timezone, client,
    );
    const { score: messageQuality, isHeuristic: mqIsHeuristic } =
      await this.mqService.scoreMessages(input.workspaceId, msgInputs, client);

    // Sub-score: review participation
    const reviewParticipation = computeReviewParticipation(
      windowAgg.totalReviews,
      windowAgg.totalPrsOpened,
    );

    // Sub-score: spread
    const spread = computeSpread(windowAgg.totalFilesTouched, windowAgg.totalCommits);

    // Composite
    const score = computeComposite({
      consistency, depth, messageQuality, reviewParticipation, spread,
    }, weights);

    const row = await this.scoreRepo.upsertScore({
      workspaceId:               input.workspaceId,
      membershipId:              input.membershipId,
      date:                      input.date,
      score,
      consistency,
      depth,
      messageQuality,
      reviewParticipation,
      spread,
      activeDaysInWindow:        windowAgg.activeDays,
      weightsUsed:               weights,
      trend7d:                   null, // computed by repository from stored rows
      trend30d:                  null,
      messageQualityIsHeuristic: mqIsHeuristic,
    }, client);

    return { row, skipped: false };
  }

  /**
   * Validates that a proposed weights object sums to 1.0 ± 1e-6.
   * Throws if invalid; used by the controller before calling upsertWeights.
   *
   * @example
   * CommitContextScoreService.validateWeights({ consistency_w: 0.30, depth_w: 0.20, ... });
   */
  static validateWeights(
    weights: Omit<ScoreWeightsRow, 'workspace_id' | 'updated_at'>,
  ): void {
    const sum =
      weights.consistency_w +
      weights.depth_w +
      weights.message_quality_w +
      weights.review_participation_w +
      weights.spread_w;
    if (Math.abs(sum - 1.0) > 1e-6) {
      throw new Error(`Score weights must sum to 1.0, got ${sum.toFixed(8)}`);
    }
  }
}

// ---------------------------------------------------------------------------
// Pure sub-score functions (exported for unit tests)
// ---------------------------------------------------------------------------

/**
 * Consistency score: normalised (1 - CV/2) where CV = stddev/mean.
 * dailyCounts must be a 14-element array with 0 for inactive days.
 *
 * @example
 * computeConsistency([1,0,2,1,0,1,2,0,1,0,1,2,1,0]) → number in [0, 100]
 */
export function computeConsistency(dailyCounts: number[]): number {
  if (dailyCounts.length === 0) return 0;

  const n    = dailyCounts.length;
  const mean = dailyCounts.reduce((a, b) => a + b, 0) / n;

  if (mean === 0) return 0;

  const variance = dailyCounts.reduce((sum, v) => sum + (v - mean) ** 2, 0) / n;
  const stddev   = Math.sqrt(variance);
  const cv       = stddev / mean;

  return Math.max(0, Math.min(100, Math.round((1 - cv / 2) * 100)));
}

/**
 * Depth score: inverted-U on average lines-per-commit.
 *
 * @example
 * computeDepth([150, 200, 100]) → ~100
 */
export function computeDepth(linesPerCommit: number[]): number {
  if (linesPerCommit.length === 0) return 0;

  const avg = linesPerCommit.reduce((a, b) => a + b, 0) / linesPerCommit.length;

  if (avg <= 5)    return 10;
  if (avg <= 50)   return Math.round(10 + (avg - 5)   / (50   - 5)   * (100 - 10));
  if (avg <= 300)  return 100;
  if (avg < 1000)  return Math.round(100 - (avg - 300) / (1000 - 300) * (100 - 10));
  return 10;
}

/**
 * Review participation: reviews_given / max(prs_authored, 1), clamped to [0, 100].
 *
 * @example
 * computeReviewParticipation(3, 2) → 100
 */
export function computeReviewParticipation(
  reviewsGiven: number,
  prsAuthored:  number,
): number {
  return Math.max(0, Math.min(100, Math.round((reviewsGiven / Math.max(prsAuthored, 1)) * 100)));
}

/**
 * Spread: files_touched / (total_commits * 5), clamped to [0, 100].
 * 5 files/commit is the normalisation denominator (expected max spread).
 *
 * @example
 * computeSpread(50, 5) → 100   (10 files per commit — capped)
 * computeSpread(10, 5) → 40    (2 files per commit)
 */
export function computeSpread(
  filesTouched: number,
  totalCommits: number,
): number {
  if (totalCommits === 0) return 0;
  return Math.max(0, Math.min(100, Math.round((filesTouched / (totalCommits * 5)) * 100)));
}

function computeComposite(
  scores:  {
    consistency:        number;
    depth:              number;
    messageQuality:     number;
    reviewParticipation: number;
    spread:             number;
  },
  weights: Pick<ScoreWeightsRow,
    'consistency_w' | 'depth_w' | 'message_quality_w' |
    'review_participation_w' | 'spread_w'>,
): number {
  const raw =
    scores.consistency        * weights.consistency_w          +
    scores.depth              * weights.depth_w                +
    scores.messageQuality     * weights.message_quality_w      +
    scores.reviewParticipation * weights.review_participation_w +
    scores.spread             * weights.spread_w;

  return Math.max(0, Math.min(100, Math.round(raw * 10) / 10));
}
