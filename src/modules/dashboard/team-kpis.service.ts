/**
 * team-kpis.service.ts
 * PRD §7.2 — Team KPI Dashboard: business logic, rollup, caching, LLM narrative.
 *
 * Design constraints (Rules §10.3, §4.2, §7.8):
 *   - Reads ONLY from pre-computed aggregates (never raw_events/normalized_events).
 *   - Team aggregates are anonymous — no ConsentGuard required on this service.
 *   - LLM call is server-side, tone-guardrail-checked, up to 2 retries.
 *   - Redis cache: 60 s warm keyed by workspace:from:to:project_id.
 *   - Today's Pulse cache: 120 s keyed by workspace:date.
 */

import { DateTime } from 'luxon';
import type { Redis } from 'ioredis';
import type { WorkspaceId } from '../../shared/types/branded.js';
import type { LLMProvider }  from '../../shared/llm/llm-provider.js';
import { passesToneGuardrail } from '../../modules/ai/tone-guardrail.js';
import { getOrSet, getCached, setCached, TODAY_PULSE_TTL_S } from '../../shared/cache/dashboard-cache.js';
import type { TeamKpisRepository } from './team-kpis.repository.js';
import type {
  TeamKpiResponse,
  TodayPulseResponse,
  CommitIntentDistribution,
  BusFactorTrendPoint,
  INTENT_KEYS,
} from './team-kpis.schemas.js';

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const TEAM_KPI_CACHE_TTL_S = 60;
const LLM_RETRY_LIMIT = 2;

// ---------------------------------------------------------------------------
// Deps interface
// ---------------------------------------------------------------------------

export interface TeamKpisServiceDeps {
  repo:        TeamKpisRepository;
  redis:       Redis;
  llm:         LLMProvider;
}

// ---------------------------------------------------------------------------
// Service
// ---------------------------------------------------------------------------

export class TeamKpisService {
  private readonly repo:  TeamKpisRepository;
  private readonly redis: Redis;
  private readonly llm:   LLMProvider;

  constructor(deps: TeamKpisServiceDeps) {
    this.repo  = deps.repo;
    this.redis = deps.redis;
    this.llm   = deps.llm;
  }

  // ---------------------------------------------------------------------------
  // GET /dashboard/team
  // ---------------------------------------------------------------------------

  /**
   * Returns rolled-up team KPI data for the given date range.
   * Cache key: dp:team_kpi:{workspaceId}:{from}:{to}:{project_id|'all'}
   *
   * @example
   * const kpis = await svc.getTeamKpis(wsId, '2026-06-01', '2026-06-18', null);
   */
  async getTeamKpis(
    workspaceId: WorkspaceId,
    dateFrom:    string,
    dateTo:      string,
    projectId:   string | null,
  ): Promise<TeamKpiResponse> {
    const cacheKey = `dp:team_kpi:${workspaceId}:${dateFrom}:${dateTo}:${projectId ?? 'all'}`;

    return getOrSet<TeamKpiResponse>(
      this.redis,
      cacheKey,
      TEAM_KPI_CACHE_TTL_S,
      () => this.#computeTeamKpis(workspaceId, dateFrom, dateTo, projectId),
    );
  }

  async #computeTeamKpis(
    workspaceId: WorkspaceId,
    dateFrom:    string,
    dateTo:      string,
    projectId:   string | null,
  ): Promise<TeamKpiResponse> {
    const [rawKpis, busTrend, ccsRow] = await Promise.all([
      this.repo.selectTeamKpis(workspaceId, dateFrom, dateTo, projectId),
      this.repo.selectBusFactorTrend(workspaceId, dateFrom, dateTo),
      this.repo.selectCcsAverage(workspaceId, dateFrom, dateTo),
    ]);

    // active_days_percentage: sum / calendar days * 100, 1 decimal place.
    const calDays = rawKpis.calendar_days_in_range ?? 1;
    const activePct = calDays > 0
      ? Math.round((rawKpis.active_days_sum / calDays) * 1000) / 10
      : 0;

    // Build bus factor trend with gap filling (null for missing days).
    const bfMap = new Map(busTrend.map((r) => [r.date, r.bus_factor]));
    const trendPoints = this.#buildTrendTimeSeries(dateFrom, dateTo, bfMap);

    // Intent distribution — normalise to closed key set, coerce to numbers.
    const intentDist = this.#normaliseIntentDistribution(rawKpis.intent_distribution);

    return {
      from:       dateFrom,
      to:         dateTo,
      project_id: projectId,

      total_commits:       Number(rawKpis.total_commits),
      total_lines_changed: Number(rawKpis.total_lines_changed),

      active_days_percentage: activePct,

      bus_factor_trend: trendPoints,

      collaboration_density_score: rawKpis.collaboration_density ?? null,

      avg_pr_cycle_time_seconds: rawKpis.avg_pr_cycle_time_seconds ?? null,
      pr_merge_rate:             rawKpis.pr_merge_rate ?? null,

      team_commit_context_score_average: ccsRow.team_ccs_average ?? null,
      eligible_ccs_developer_count:      ccsRow.eligible_developer_count,

      commit_intent_distribution: intentDist,
    };
  }

  // ---------------------------------------------------------------------------
  // GET /dashboard/team/today-pulse
  // ---------------------------------------------------------------------------

  /**
   * Composes the Today's Pulse card:
   *   1. Load team-level insights for today (workspace-tz).
   *   2. Call LLM for a one-line narrative (tone-guardrail, up to 2 retries).
   *   3. Return insights + narrative (null on failure) + confidence flag.
   *
   * Cache key: dp:today_pulse:{workspaceId}:{dateStr} — 120 s TTL.
   *
   * @example
   * const pulse = await svc.getTodayPulse(wsId, 'America/New_York');
   */
  async getTodayPulse(workspaceId: WorkspaceId, workspaceTz: string): Promise<TodayPulseResponse> {
    const todayDate  = DateTime.now().setZone(workspaceTz).toISODate()!;
    const cacheKey   = `dp:today_pulse:${workspaceId}:${todayDate}`;

    const cached = await getCached<TodayPulseResponse>(this.redis, cacheKey);
    if (cached) return cached;

    const result = await this.#computeTodayPulse(workspaceId, todayDate);
    await setCached(this.redis, cacheKey, result, TODAY_PULSE_TTL_S);
    return result;
  }

  async #computeTodayPulse(
    workspaceId: WorkspaceId,
    todayDate:   string,
  ): Promise<TodayPulseResponse> {
    const [insightRows, promptTemplate] = await Promise.all([
      this.repo.selectTodayPulseInsights(workspaceId, todayDate),
      this.repo.selectTodayPulsePrompt(),
    ]);

    const insights = insightRows.map((r) => ({
      id:         r.id,
      type:       r.type,
      severity:   r.severity as 'info' | 'warning' | 'critical',
      body:       r.body,
      confidence: r.confidence as 'high' | 'medium' | 'low',
    }));

    // Attempt LLM narrative generation.
    let narrative: string | null = null;
    let narrativeConfidence: 'ai' | 'unavailable' = 'unavailable';

    if (promptTemplate && insights.length > 0) {
      const prompt = this.#buildNarrativePrompt(promptTemplate.body, insights);
      narrative = await this.#generateNarrativeWithRetry(prompt);
      if (narrative) narrativeConfidence = 'ai';
    }

    return {
      date:                 todayDate,
      insights,
      narrative,
      narrative_confidence: narrativeConfidence,
      generated_at:         new Date().toISOString(),
    };
  }

  // ---------------------------------------------------------------------------
  // Private helpers
  // ---------------------------------------------------------------------------

  /** Build a complete date series with bus factor values, filling gaps with null. */
  #buildTrendTimeSeries(
    dateFrom: string,
    dateTo:   string,
    bfMap:    Map<string, number | null>,
  ): BusFactorTrendPoint[] {
    const points: BusFactorTrendPoint[] = [];
    let current = DateTime.fromISO(dateFrom);
    const end   = DateTime.fromISO(dateTo);

    while (current <= end) {
      const dateStr = current.toISODate()!;
      points.push({
        date:       dateStr,
        bus_factor: bfMap.has(dateStr) ? (bfMap.get(dateStr) ?? null) : null,
      });
      current = current.plus({ days: 1 });
    }

    return points;
  }

  /** Normalise raw JSONB intent_distribution to the closed INTENT_KEYS set. */
  #normaliseIntentDistribution(
    raw: Record<string, string> | null | undefined,
  ): CommitIntentDistribution {
    const safeRaw = raw ?? {};
    return {
      feature:      Number(safeRaw['feature']      ?? 0),
      bugfix:       Number(safeRaw['bugfix']        ?? 0),
      refactor:     Number(safeRaw['refactor']      ?? 0),
      test:         Number(safeRaw['test']          ?? 0),
      docs:         Number(safeRaw['docs']          ?? 0),
      chore:        Number(safeRaw['chore']         ?? 0),
      unclassified: Number(safeRaw['unclassified']  ?? 0),
    };
  }

  /** Build the LLM prompt from template body + structured insight summaries. */
  #buildNarrativePrompt(
    templateBody: string,
    insights:     Array<{ severity: string; body: string }>,
  ): string {
    const insightLines = insights
      .map((i, idx) => `${idx + 1}. [${i.severity.toUpperCase()}] ${i.body}`)
      .join('\n');

    return templateBody.replace('{{insights}}', insightLines);
  }

  /**
   * Call the LLM up to LLM_RETRY_LIMIT times, applying the tone guardrail
   * to each response. Returns the first passing narrative or null.
   */
  async #generateNarrativeWithRetry(prompt: string): Promise<string | null> {
    for (let attempt = 0; attempt < LLM_RETRY_LIMIT; attempt++) {
      try {
        const response = await this.llm.complete({
          prompt,
          max_tokens: 120,
          temperature: 0.3,
        });

        const narrative = response.text.trim();
        if (passesToneGuardrail(narrative)) {
          return narrative;
        }
      } catch {
        // LLM call failed; retry.
      }
    }
    return null;
  }
}
