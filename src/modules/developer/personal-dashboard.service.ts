/**
 * personal-dashboard.service.ts — Module 9.1 Developer Personal Dashboard.
 *
 * Orchestrates the six repository calls and builds the full dashboard
 * response.  No ConsentGuard invocation — developer is always authorised
 * to see their own data regardless of consent state (PRD §9 / task spec:
 * "developer viewing own data is ALWAYS authorized regardless of their
 * own consent state").
 *
 * Plan gate: Growth-plan only (PRD §12.1). Enforced by assertPlanAllows()
 * before any data access — throws FEATURE_NOT_IN_PLAN with upgrade_to.
 *
 * Redis cache: key `me:dashboard:{userId}:{workspaceId}:{range}`, TTL 60 s
 * (task spec). Cache set after successful response assembly.  Cache miss
 * falls through to all DB queries.  Warm-path heatmap cache (Postgres,
 * activity_heatmap_cache) is checked inside buildHeatmap() separately.
 *
 * Rules §7.5  — service orchestrates repositories; no SQL here.
 * Rules §7.7  — no SQL.
 * Rules §10.3 — all data from pre-computed aggregate tables.
 */

import { DateTime } from 'luxon';
import { AppError } from '../../shared/errors/codes.js';
import type { WorkspaceId, MembershipId } from '../../shared/types/branded.js';
import type { PlanResolver } from '../../shared/billing/plan-limits.js';
import type { PersonalDashboardRepository } from './personal-dashboard.repository.js';
import type {
  DashboardRange,
  PersonalDashboardResponse,
  CommitContextScoreDetail,
  DayActivity,
  CommitIntentBreakdown,
} from './personal-dashboard.schemas.js';

/** Redis-compatible cache interface (subset of ioredis). */
export interface CacheClient {
  get(key: string): Promise<string | null>;
  set(key: string, value: string, mode: 'EX', ttl: number): Promise<void>;
}

export class PersonalDashboardService {
  constructor(
    private readonly repo:         PersonalDashboardRepository,
    private readonly planResolver: PlanResolver,
    private readonly cache:        CacheClient,
  ) {}

  /**
   * Main entry point for GET /api/v1/me/dashboard.
   *
   * @param userId      - From req.user.id (authenticated session).
   * @param workspaceId - From req path param :workspaceId.
   * @param range       - Query param (default 'last_7_days').
   *
   * @throws MEMBERSHIP_NOT_FOUND (404) when the user has no active membership.
   * @throws FEATURE_NOT_IN_PLAN (403)  when workspace is not on Growth plan.
   *
   * @example
   * const dashboard = await service.getDashboard(userId, workspaceId, 'last_7_days');
   */
  async getDashboard(
    userId:      string,
    workspaceId: WorkspaceId,
    range:       DashboardRange,
  ): Promise<PersonalDashboardResponse> {
    // ── 1. Resolve membership (derives membership_id from session, never param) ──
    const membership = await this.repo.findMembership(userId, workspaceId);
    if (!membership) {
      throw new AppError('MEMBERSHIP_NOT_FOUND', { workspaceId });
    }
    const membershipId = membership.membership_id as MembershipId;

    // ── 2. Plan gate — Growth-plan only (PRD §12.1) ────────────────────────────
    await this.#assertPlanAllows(workspaceId);

    // ── 3. Redis cache check ────────────────────────────────────────────────────
    const cacheKey = `me:dashboard:${userId}:${workspaceId}:${range}`;
    const cached   = await this.cache.get(cacheKey);
    if (cached) {
      return JSON.parse(cached) as PersonalDashboardResponse;
    }

    // ── 4. Compute workspace-local date range ───────────────────────────────────
    const tz      = membership.workspace_timezone;
    const today   = DateTime.now().setZone(tz).toISODate()!;
    const { rangeFrom, rangeTo } = this.#resolveRange(range, today, tz);

    // ── 5. Parallel data fetch ─────────────────────────────────────────────────
    const [
      summaryRow,
      scoreRow,
      heatmap,
      dailyChart,
      prActivity,
      intentRow,
      metaRow,
    ] = await Promise.all([
      this.repo.getSummaryCards(membershipId, rangeFrom, rangeTo),
      this.repo.getLatestScore(membershipId, today),
      this.#buildHeatmap(membershipId, membership.workspace_id as WorkspaceId, today),
      this.repo.getDailyChart(membershipId, rangeFrom, rangeTo),
      this.repo.getPrActivity(membershipId, rangeFrom, rangeTo),
      this.repo.getIntentBreakdown(membershipId, rangeFrom, rangeTo),
      this.repo.getMostActiveAndBusiest(membershipId, rangeFrom, rangeTo),
    ]);

    // ── 6. Assemble response ───────────────────────────────────────────────────
    const scoreDetail: CommitContextScoreDetail | null = scoreRow
      ? {
          score:                        scoreRow.score,
          consistency:                  scoreRow.consistency,
          depth:                        scoreRow.depth,
          message_quality:              scoreRow.message_quality,
          review_participation:         scoreRow.review_participation,
          spread:                       scoreRow.spread,
          active_days_in_window:        scoreRow.active_days_in_window,
          weights_used:                 scoreRow.weights_used,
          trend_7d:                     scoreRow.trend_7d,
          trend_30d:                    scoreRow.trend_30d,
          message_quality_is_heuristic: scoreRow.message_quality_is_heuristic,
          score_date:                   scoreRow.score_date,
          computed_at:                  scoreRow.computed_at?.toISOString() ?? null,
        }
      : null;

    const intentBreakdown: CommitIntentBreakdown = this.#buildIntentBreakdown(intentRow);

    const paddedChart = this.#padDayRange(dailyChart, rangeFrom, rangeTo);

    const response: PersonalDashboardResponse = {
      range,
      range_from:  rangeFrom,
      range_to:    rangeTo,
      summary_cards: {
        commits_this_week:            summaryRow.commits_this_week,
        lines_changed:                summaryRow.lines_changed,
        lines_added:                  summaryRow.lines_added,
        lines_removed:                summaryRow.lines_removed,
        commits_in_range:             summaryRow.commits_in_range,
        current_streak:               summaryRow.current_streak,
        current_commit_context_score: scoreDetail,
      },
      activity_heatmap:      heatmap,
      daily_activity_chart:  paddedChart,
      pr_activity_summary: {
        prs_opened:    prActivity.prs_opened,
        prs_merged:    prActivity.prs_merged,
        prs_reviewed:  prActivity.prs_reviewed,
        comments_made: prActivity.comments_made,
      },
      commit_intent_breakdown: intentBreakdown,
      most_active_project_id:  metaRow.most_active_project_id ?? null,
      busiest_day:             metaRow.busiest_day ?? null,
    };

    // ── 7. Populate Redis cache (60 s TTL per task spec) ──────────────────────
    await this.cache.set(cacheKey, JSON.stringify(response), 'EX', 60);

    return response;
  }

  // ---------------------------------------------------------------------------
  // Private helpers
  // ---------------------------------------------------------------------------

  /** Throws FEATURE_NOT_IN_PLAN when the workspace is not on the Growth plan. */
  async #assertPlanAllows(workspaceId: WorkspaceId): Promise<void> {
    const plan = await this.planResolver.resolvePlan(workspaceId);
    if (plan !== 'growth') {
      throw new AppError('FEATURE_NOT_IN_PLAN', {
        feature:    'developer_personal_view',
        upgrade_to: 'growth',
      });
    }
  }

  /**
   * Resolves the range_from and range_to calendar dates (YYYY-MM-DD)
   * in the workspace local timezone.
   */
  #resolveRange(
    range:  DashboardRange,
    today:  string,
    tz:     string,
  ): { rangeFrom: string; rangeTo: string } {
    const todayDt = DateTime.fromISO(today, { zone: tz });
    let rangeFrom: string;

    switch (range) {
      case 'today':
        rangeFrom = today;
        break;
      case 'last_7_days':
        rangeFrom = todayDt.minus({ days: 6 }).toISODate()!;
        break;
      case 'last_30_days':
        rangeFrom = todayDt.minus({ days: 29 }).toISODate()!;
        break;
      case 'last_90_days':
        rangeFrom = todayDt.minus({ days: 89 }).toISODate()!;
        break;
    }

    return { rangeFrom, rangeTo: today };
  }

  /**
   * Builds the 90-day heatmap, checking the warm Postgres cache first.
   * On cache-miss: queries dev_daily_aggregates, pads zeros, writes cache.
   *
   * Always returns exactly 90 entries.
   */
  async #buildHeatmap(
    membershipId: MembershipId,
    workspaceId:  WorkspaceId,
    asOfDate:     string,
  ): Promise<DayActivity[]> {
    // Warm-path: check Postgres cache (TTL 1 hour)
    const cached = await this.repo.getCachedHeatmap(membershipId, asOfDate);
    if (cached) return cached;

    // Cold-path: fetch from dev_daily_aggregates
    const rows = await this.repo.getHeatmapRows(membershipId, asOfDate);

    // Build 90-day grid
    const countByDate = new Map<string, number>(
      rows.map((r) => [r.date, r.commit_count]),
    );

    const grid: DayActivity[] = [];
    const ceiling = DateTime.fromISO(asOfDate);
    for (let i = 89; i >= 0; i--) {
      const d = ceiling.minus({ days: i }).toISODate()!;
      grid.push({ date: d, commit_count: countByDate.get(d) ?? 0 });
    }

    // Write warm-path cache (non-blocking: we don't await failures)
    this.repo.upsertHeatmapCache(membershipId, workspaceId, asOfDate, grid).catch(() => {
      // Cache write failure is non-fatal (Rules §9.11 degradation principle).
    });

    return grid;
  }

  /**
   * Builds the intent breakdown with percentage fractions.
   * All percentages are 0 when total_commits = 0.
   */
  #buildIntentBreakdown(
    row: {
      feature: number; bugfix: number; refactor: number;
      test: number; docs: number; chore: number; unclassified: number;
      total_commits: number;
    },
  ): CommitIntentBreakdown {
    const total = row.total_commits;
    const pct   = (n: number): number =>
      total > 0 ? Math.round((n / total) * 1000) / 10 : 0; // 1 decimal

    return {
      feature:      row.feature,
      bugfix:       row.bugfix,
      refactor:     row.refactor,
      test:         row.test,
      docs:         row.docs,
      chore:        row.chore,
      unclassified: row.unclassified,
      total_commits: total,
      percentages: {
        feature:      pct(row.feature),
        bugfix:       pct(row.bugfix),
        refactor:     pct(row.refactor),
        test:         pct(row.test),
        docs:         pct(row.docs),
        chore:        pct(row.chore),
        unclassified: pct(row.unclassified),
      },
    };
  }

  /**
   * Pads a sparse activity list with zero-count days across the full range.
   * Returns one entry per calendar day in [rangeFrom, rangeTo].
   */
  #padDayRange(
    rows:      Array<{ date: string; commit_count: number }>,
    rangeFrom: string,
    rangeTo:   string,
  ): DayActivity[] {
    const countByDate = new Map<string, number>(
      rows.map((r) => [r.date, r.commit_count]),
    );

    const result: DayActivity[] = [];
    let cursor = DateTime.fromISO(rangeFrom);
    const end  = DateTime.fromISO(rangeTo);

    while (cursor <= end) {
      const d = cursor.toISODate()!;
      result.push({ date: d, commit_count: countByDate.get(d) ?? 0 });
      cursor = cursor.plus({ days: 1 });
    }

    return result;
  }
}
