/**
 * individual-kpis.service.ts
 * PRD §7.3 — Individual KPI dashboard: business logic.
 *
 * TWO public methods:
 *
 *   getIndividualKpis()
 *     Full drilldown for a developer. Consent determines the response shape:
 *       - individual_consent + metrics_consent=true  → consent_status='full'
 *       - accepted_no_consent / metrics_consent=false → consent_status='score_trend_only'
 *       - not_invited / paused                        → throws (guard propagates)
 *       - pending                                     → consent_status='score_trend_only'
 *         (PRD §3.6: score trend always visible to manager, pending is treated the
 *          same as accepted_no_consent for the trend-only view)
 *
 *   getScoreTrend()
 *     Explicit score-trend-only endpoint.
 *     Allowed for: accepted_no_consent, individual_consent (any metrics_consent).
 *     NOT allowed for: not_invited → throws CONSENT_NOT_GRANTED.
 *                      pending     → throws CONSENT_NOT_GRANTED (invitation not yet acted on).
 *                      paused      → throws TRACKING_PAUSED.
 *
 * RBAC is enforced in the controller before reaching this service.
 * Cache TTL: 30 s for individual views (Backend Plan §14.4).
 */

import type { Redis }           from 'ioredis';
import type { Pool }            from 'pg';
import { AppError }             from '../../shared/errors/codes.js';
import { computeConsentFingerprint } from '../../shared/cache/consent-fingerprint.js';
import { getOrSet }             from '../../shared/cache/dashboard-cache.js';
import type { IndividualKpisRepository } from './individual-kpis.repository.js';
import type { ConsentGuard, ViewerContext } from '../consent/consent.guard.js';
import type { ConsentRepository } from '../consent/consent.repository.js';
import type { MembershipId, WorkspaceId } from '../../shared/types/branded.js';
import {
  consistencyRatingFromScore,
  normaliseIntent,
} from './individual-kpis.schemas.js';
import type {
  IndividualKpiResponse,
  IndividualKpiFullResponse,
  IndividualKpiTrendOnlyResponse,
  ScoreTrendResponse,
  CcsSubScores,
} from './individual-kpis.schemas.js';

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const INDIVIDUAL_CACHE_TTL_S = 30;

// ---------------------------------------------------------------------------
// Deps
// ---------------------------------------------------------------------------

export interface IndividualKpisServiceDeps {
  repo:         IndividualKpisRepository;
  redis:        Redis;
  db:           Pool;
  consentGuard: ConsentGuard;
  consentRepo:  ConsentRepository;
}

// ---------------------------------------------------------------------------
// Service
// ---------------------------------------------------------------------------

export class IndividualKpisService {
  private readonly repo:         IndividualKpisRepository;
  private readonly redis:        Redis;
  private readonly db:           Pool;
  private readonly consentGuard: ConsentGuard;
  private readonly consentRepo:  ConsentRepository;

  constructor(deps: IndividualKpisServiceDeps) {
    this.repo         = deps.repo;
    this.redis        = deps.redis;
    this.db           = deps.db;
    this.consentGuard = deps.consentGuard;
    this.consentRepo  = deps.consentRepo;
  }

  // ---------------------------------------------------------------------------
  // GET /individual/:membershipId
  // ---------------------------------------------------------------------------

  /**
   * Full individual KPI endpoint with consent-driven projection.
   *
   * Returns 'full' when developer has individual_consent + metrics_consent=true.
   * Returns 'score_trend_only' for accepted_no_consent, pending, or
   * individual_consent with metrics_consent=false.
   *
   * Throws CONSENT_NOT_GRANTED for not_invited.
   * Throws TRACKING_PAUSED for paused.
   *
   * @example
   * const kpis = await svc.getIndividualKpis(viewer, wsId, memberId, '2026-06-01', '2026-06-18');
   */
  async getIndividualKpis(
    viewer:       ViewerContext,
    workspaceId:  WorkspaceId,
    membershipId: MembershipId,
    dateFrom:     string,
    dateTo:       string,
  ): Promise<IndividualKpiResponse> {
    // Step 1: look up raw consent state to decide the response shape.
    // We do NOT use assertCanView here because we want 'score_trend_only' for
    // accepted_no_consent/pending rather than a throw.
    const consentState = await this.consentRepo.findByMembershipId(membershipId);

    if (!consentState || consentState.state === 'not_invited') {
      throw new AppError('CONSENT_NOT_GRANTED', { subjectMembershipId: membershipId });
    }
    if (consentState.state === 'paused') {
      throw new AppError('TRACKING_PAUSED', { subjectMembershipId: membershipId });
    }

    const wantsFull =
      consentState.state === 'individual_consent' &&
      consentState.metrics_consent === true;

    if (!wantsFull) {
      // Score-trend-only branch: pending, accepted_no_consent, or
      // individual_consent with metrics_consent=false
      return this.#scoreTrendOnly(workspaceId, membershipId, dateFrom, dateTo);
    }

    // Step 2: full path — call assertCanView to get the CheckedConsent token
    // required by repository methods (Rules §4.2.3).
    const checked = await this.consentGuard.assertCanView(viewer, membershipId, 'metrics');

    // Step 3: cache with consent fingerprint
    const consentFp = await computeConsentFingerprint(workspaceId, this.db, this.redis);
    const key       = `dp:indiv_kpi:${workspaceId}:${membershipId}:${dateFrom}:${dateTo}:${consentFp}`;

    return getOrSet<IndividualKpiFullResponse>(
      this.redis,
      key,
      INDIVIDUAL_CACHE_TTL_S,
      () => this.#computeFull(workspaceId, membershipId, dateFrom, dateTo, checked),
    );
  }

  // ---------------------------------------------------------------------------
  // GET /individual/:membershipId/score-trend
  // ---------------------------------------------------------------------------

  /**
   * Score-trend-only endpoint.
   *
   * Allowed for: accepted_no_consent, individual_consent (any metrics_consent level).
   * NOT allowed for: not_invited → CONSENT_NOT_GRANTED.
   *                  pending     → CONSENT_NOT_GRANTED.
   *                  paused      → TRACKING_PAUSED.
   *
   * PRD §3.6 clarification: "score trend always visible to manager" applies to
   * accepted_no_consent only. pending means the invitation has not been acted on —
   * no data is accessible (same as not_invited for external purposes).
   *
   * @example
   * const trend = await svc.getScoreTrend(wsId, memberId, 30);
   */
  async getScoreTrend(
    workspaceId:  WorkspaceId,
    membershipId: MembershipId,
    days:         number,
  ): Promise<ScoreTrendResponse> {
    const consentState = await this.consentRepo.findByMembershipId(membershipId);

    if (!consentState || consentState.state === 'not_invited') {
      throw new AppError('CONSENT_NOT_GRANTED', { subjectMembershipId: membershipId });
    }
    if (consentState.state === 'pending') {
      // Invitation not yet accepted — no data accessible (Rules §4.1)
      throw new AppError('CONSENT_NOT_GRANTED', { subjectMembershipId: membershipId });
    }
    if (consentState.state === 'paused') {
      throw new AppError('TRACKING_PAUSED', { subjectMembershipId: membershipId });
    }

    // accepted_no_consent + individual_consent (any metrics flag) → score trend allowed
    const key = `dp:score_trend:${workspaceId}:${membershipId}:${days}d`;

    return getOrSet<ScoreTrendResponse>(
      this.redis,
      key,
      INDIVIDUAL_CACHE_TTL_S,
      async () => {
        const { trend, trend_7d, trend_30d } = await this.repo.selectScoreTrendOnly(
          workspaceId, membershipId, days,
        );
        const today = new Date().toISOString().slice(0, 10);
        const from  = new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10);

        return {
          membership_id:  membershipId,
          from,
          to:             today,
          consent_status: 'score_trend_only' as const,
          trend,
          trend_7d,
          trend_30d,
        };
      },
    );
  }

  // ---------------------------------------------------------------------------
  // Private helpers
  // ---------------------------------------------------------------------------

  async #scoreTrendOnly(
    workspaceId:  WorkspaceId,
    membershipId: MembershipId,
    dateFrom:     string,
    dateTo:       string,
  ): Promise<IndividualKpiTrendOnlyResponse> {
    const days = Math.max(
      7,
      Math.round((new Date(dateTo).getTime() - new Date(dateFrom).getTime()) / 86_400_000),
    );
    const key = `dp:indiv_trend:${workspaceId}:${membershipId}:${dateFrom}:${dateTo}`;

    return getOrSet<IndividualKpiTrendOnlyResponse>(
      this.redis,
      key,
      INDIVIDUAL_CACHE_TTL_S,
      async () => {
        const { trend, trend_7d, trend_30d } = await this.repo.selectScoreTrendOnly(
          workspaceId, membershipId, days,
        );
        return {
          membership_id:  membershipId,
          from:           dateFrom,
          to:             dateTo,
          consent_status: 'score_trend_only' as const,
          ccs_trend:      trend,
          trend_7d,
          trend_30d,
        };
      },
    );
  }

  async #computeFull(
    workspaceId:  WorkspaceId,
    membershipId: MembershipId,
    dateFrom:     string,
    dateTo:       string,
    checked:      import('../../shared/types/branded.js').CheckedConsent,
  ): Promise<IndividualKpiFullResponse> {
    // Parallel fetch — all require CheckedConsent
    const [
      developerName,
      { commitFrequency, linesChanged, intentRaw },
      weeklyRows,
      { trend, latest: latestCcs },
      heatmap,
      prCounts,
    ] = await Promise.all([
      this.repo.selectDeveloperName(membershipId, checked),
      this.repo.selectDailyAggregates(workspaceId, membershipId, dateFrom, dateTo, checked),
      this.repo.selectWeeklyAggregates(workspaceId, membershipId, dateFrom, dateTo, checked),
      this.repo.selectScoreTrend(workspaceId, membershipId, dateFrom, dateTo, checked),
      this.repo.selectActiveHoursHeatmap(workspaceId, membershipId, dateFrom, dateTo, checked),
      this.repo.selectPrCounts(workspaceId, membershipId, dateFrom, dateTo, checked),
    ]);

    // Consistency score: average across weeks in range
    const consistencyScores = weeklyRows
      .map((w) => w.consistency_score)
      .filter((s): s is number => s !== null);
    const avgConsistency = consistencyScores.length > 0
      ? consistencyScores.reduce((a, b) => a + b, 0) / consistencyScores.length
      : null;

    // Current streak: most recent week row's streak_count (rows are DESC)
    const currentStreak = weeklyRows[0]?.streak_count ?? 0;

    // Streak record: max streak across all rows in range
    const streakRecord = weeklyRows.reduce(
      (max, w) => Math.max(max, w.streak_count),
      0,
    );

    // Most active project: most-frequently appearing busiest_project_id
    const projectCounts = new Map<string, number>();
    for (const w of weeklyRows) {
      if (w.busiest_project_id) {
        projectCounts.set(w.busiest_project_id, (projectCounts.get(w.busiest_project_id) ?? 0) + 1);
      }
    }
    let mostActiveProjectId: string | null = null;
    let maxCount = 0;
    for (const [pid, count] of projectCounts) {
      if (count > maxCount) {
        maxCount = count;
        mostActiveProjectId = pid;
      }
    }

    // Sub-score breakdown from latest CCS row
    const ccsSubScores: CcsSubScores | null = latestCcs
      ? {
          consistency:          latestCcs.consistency,
          depth:                latestCcs.depth,
          message_quality:      latestCcs.message_quality,
          review_participation: latestCcs.review_participation,
          spread:               latestCcs.spread,
          weights_used: {
            consistency_w:          latestCcs.weights_used['consistency_w']           ?? 0.25,
            depth_w:                latestCcs.weights_used['depth_w']                 ?? 0.20,
            message_quality_w:      latestCcs.weights_used['message_quality_w']       ?? 0.20,
            review_participation_w: latestCcs.weights_used['review_participation_w']  ?? 0.20,
            spread_w:               latestCcs.weights_used['spread_w']                ?? 0.15,
          },
        }
      : null;

    // PR ratio
    const prRatio = prCounts.prs_authored > 0
      ? Math.round((prCounts.prs_reviewed / prCounts.prs_authored) * 100) / 100
      : null;

    return {
      membership_id:   membershipId,
      developer_name:  developerName,
      from:            dateFrom,
      to:              dateTo,
      consent_status:  'full' as const,

      commit_frequency_chart: commitFrequency,
      lines_changed_chart:    linesChanged,

      ccs_trend:    trend,
      ccs_sub_scores: ccsSubScores,
      trend_7d:     latestCcs?.trend_7d  ?? null,
      trend_30d:    latestCcs?.trend_30d ?? null,

      active_hours_heatmap: heatmap,

      prs_authored: prCounts.prs_authored,
      prs_reviewed: prCounts.prs_reviewed,
      pr_ratio:     prRatio,

      current_streak:  currentStreak,
      streak_record:   streakRecord,

      most_active_project_id: mostActiveProjectId,

      consistency_rating: consistencyRatingFromScore(avgConsistency),
      consistency_score:  avgConsistency !== null
        ? Math.round(avgConsistency * 100) / 100
        : null,

      commit_intent_breakdown: normaliseIntent(intentRaw as Record<string, string>),
    };
  }
}
