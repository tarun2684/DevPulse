/**
 * leaderboard.service.ts
 * PRD §7.6 — Leaderboard: business logic.
 *
 * Key design decisions:
 *
 *   1. Feature gate: workspace_flags.leaderboard_enabled is checked first.
 *      When false (or when no row exists and default is true but feature has
 *      been explicitly disabled), return 404 FEATURE_DISABLED.
 *
 *   2. Consent filtering in SQL: selectLeaderboardScores() only returns rows
 *      for individual_consent+metrics=true members. The service trusts this
 *      and does NOT re-check consent. This is deliberate — the repository
 *      query is the gating mechanism; no post-filter loop.
 *
 *   3. No rank/position emitted: markTopThreeAndShuffle() marks the top-three
 *      badge then Fisher-Yates shuffles before returning, destroying ordinal
 *      information. The service never sets a rank field.
 *
 *   4. Redis cache: 60 s, keyed by
 *      dp:leaderboard:{workspaceId}:{from}:{to}:{consentFP}
 *      Consent fingerprint rotates the key on any consent change.
 *
 *   5. Score is an average of daily CCS values in range. When all score rows
 *      in the range are NULL (fewer than 3 active days on every day), the card
 *      still appears with score_value=null and band='building'. The card is
 *      included because the developer has consented — absence would signal
 *      something about their activity.
 */

import type { Redis }         from 'ioredis';
import type { Pool }          from 'pg';
import { AppError }           from '../../shared/errors/codes.js';
import { computeConsentFingerprint } from '../../shared/cache/consent-fingerprint.js';
import { getOrSet }           from '../../shared/cache/dashboard-cache.js';
import type { LeaderboardRepository } from './leaderboard.repository.js';
import type { WorkspaceId }   from '../../shared/types/branded.js';
import {
  computeScoreBand,
  computeAchievementBadges,
  markTopThreeAndShuffle,
  trendFromDelta,
  type LeaderboardResponse,
  type LeaderboardCard,
} from './leaderboard.schemas.js';

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const LEADERBOARD_CACHE_TTL_S = 60;

// ---------------------------------------------------------------------------
// Deps
// ---------------------------------------------------------------------------

export interface LeaderboardServiceDeps {
  repo:  LeaderboardRepository;
  redis: Redis;
  db:    Pool;
}

// ---------------------------------------------------------------------------
// Service
// ---------------------------------------------------------------------------

export class LeaderboardService {
  private readonly repo:  LeaderboardRepository;
  private readonly redis: Redis;
  private readonly db:    Pool;

  constructor(deps: LeaderboardServiceDeps) {
    this.repo  = deps.repo;
    this.redis = deps.redis;
    this.db    = deps.db;
  }

  /**
   * Returns the leaderboard card view for the workspace.
   *
   * Throws AppError FEATURE_DISABLED (404) when leaderboard_enabled=false.
   *
   * @example
   * const board = await svc.getLeaderboard(wsId, '2026-06-01', '2026-06-18');
   */
  async getLeaderboard(
    workspaceId: WorkspaceId,
    dateFrom:    string,
    dateTo:      string,
  ): Promise<LeaderboardResponse> {
    // Step 1: feature gate — checked before cache to keep cache clean
    const flags = await this.repo.selectWorkspaceFlags(workspaceId);
    const enabled = flags?.leaderboard_enabled ?? true;
    if (!enabled) {
      throw new AppError('FEATURE_DISABLED');
    }

    // Step 2: cache with consent fingerprint
    const consentFp = await computeConsentFingerprint(workspaceId, this.db, this.redis);
    const cacheKey  = `dp:leaderboard:${workspaceId}:${dateFrom}:${dateTo}:${consentFp}`;

    return getOrSet<LeaderboardResponse>(
      this.redis,
      cacheKey,
      LEADERBOARD_CACHE_TTL_S,
      () => this._compute(workspaceId, dateFrom, dateTo),
    );
  }

  // ---------------------------------------------------------------------------
  // Private
  // ---------------------------------------------------------------------------

  async _compute(
    workspaceId: WorkspaceId,
    dateFrom:    string,
    dateTo:      string,
  ): Promise<LeaderboardResponse> {
    const [scoreRows, excludedCount] = await Promise.all([
      this.repo.selectLeaderboardScores(workspaceId, dateFrom, dateTo),
      this.repo.selectExcludedCount(workspaceId),
    ]);

    // Build cards (no rank/position — see schema file for design rationale)
    const cards: LeaderboardCard[] = scoreRows.map((row) => ({
      membership_id:      row.membership_id,
      developer_name:     row.developer_name,
      score_band:         computeScoreBand(row.avg_score),
      score_value:        row.avg_score ?? null,
      trend_direction:    trendFromDelta(row.latest_trend_7d),
      achievement_badges: computeAchievementBadges(
        row.avg_consistency,
        row.avg_depth,
        row.avg_message_quality,
        row.avg_review_participation,
        row.avg_spread,
        row.active_days,
      ),
      top_three_badge: false, // overwritten by markTopThreeAndShuffle below
    }));

    // Mark top-three by score then shuffle — ordinal information destroyed
    const shuffledCards = markTopThreeAndShuffle(cards);

    return {
      workspace_id:              workspaceId,
      from:                      dateFrom,
      to:                        dateTo,
      cards:                     shuffledCards,
      count_excluded_by_consent: excludedCount,
    };
  }
}
