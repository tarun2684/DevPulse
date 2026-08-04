/**
 * dashboard.service.ts
 * PRD §7.1 — Dashboard shell business logic.
 *
 * Responsibilities:
 *   1. resolveParams()    — expand preset to concrete dates; validate retention
 *                           boundary; compute consent fingerprint.
 *   2. getTodaysPulse()   — fetch team-level AI Today's Pulse card (cached).
 *   3. isBusinessHours()  — workspace-tz TTL selection for Redis.
 *
 * Rules §7.7: service orchestrates repositories — no SQL here.
 * Rules §5.4.3: no external I/O inside DB transactions.
 * Rules §4.10.1: new data surfaces default to most restrictive visibility.
 *
 * ConsentGuard note: Today's Pulse reads only subject_type='team' insights.
 * Team-level insights carry no individual attribution (Rules §4.3).  No per-
 * developer ConsentGuard call is required for this surface.  If view='individual'
 * and developer_membership_id filters are supplied, the controller is responsible
 * for calling ConsentGuard.assertCanView before adding individual KPI data (those
 * come from separate Module 7.3 endpoints, not this shell endpoint).
 */

import { DateTime } from 'luxon';
import { AppError }   from '../../shared/errors/codes.js';
import {
  buildTodaysPulseCacheKey,
  getCached,
  setCached,
  TODAY_PULSE_TTL_S,
} from '../../shared/cache/dashboard-cache.js';
import {
  computeConsentFingerprint,
} from '../../shared/cache/consent-fingerprint.js';
import type { Redis }                from 'ioredis';
import type { Pool }                 from 'pg';
import type { WorkspaceId }          from '../../shared/types/branded.js';
import type { DashboardRepository }  from './dashboard.repository.js';
import type { TodayPulseRow }        from './dashboard.repository.js';
import type {
  DashboardQuery,
  DashboardView,
  RangePreset,
  ResolvedDashboardParams,
} from './dashboard.schemas.js';
import { MAX_RANGE_DAYS } from './dashboard.schemas.js';

/** Shape returned by getTodaysPulse(). */
export interface TodaysPulseCard {
  generated_at:   string;
  insights:       TodayPulseRow[];
  ai_available:   boolean;
}

export class DashboardService {
  constructor(
    private readonly repo:  DashboardRepository,
    private readonly db:    Pool,
    private readonly redis: Redis,
  ) {}

  /**
   * Resolves a DashboardQuery (which may contain a preset shorthand) into
   * concrete dates, validates against the retention boundary, and attaches the
   * current consent fingerprint.
   *
   * Throws:
   *   - VALIDATION_ERROR (400) if the resolved range exceeds retention.
   *   - VALIDATION_ERROR (400) if date_from is before the oldest retained date.
   *
   * @example
   * const params = await service.resolveParams(workspaceId, query, retentionMonths);
   */
  async resolveParams(
    workspaceId:     WorkspaceId,
    query:           DashboardQuery,
    retentionMonths: number,
    workspaceTz:     string,
  ): Promise<ResolvedDashboardParams> {
    const { dateFrom, dateTo } = this.#expandDateRange(query, workspaceTz);

    // Retention boundary: oldest date we have data for.
    const retentionBoundary = DateTime.now()
      .setZone(workspaceTz)
      .minus({ months: retentionMonths })
      .toISODate()!;

    if (dateFrom < retentionBoundary) {
      throw new AppError('VALIDATION_ERROR', {
        field:   'date_from',
        message: `date_from is before the workspace retention boundary (${retentionBoundary})`,
        retention_boundary: retentionBoundary,
      });
    }

    const consentFingerprint = await computeConsentFingerprint(workspaceId, this.db, this.redis);

    return {
      view:               query.view,
      dateFrom,
      dateTo,
      projectIds:         query.project_id,
      membershipIds:      query.developer_membership_id,
      repositoryIds:      query.repository_id,
      consentFingerprint,
    };
  }

  /**
   * Returns the AI Today's Pulse card for the team view. Caches the result
   * for TODAY_PULSE_TTL_S seconds.
   *
   * Returns ai_available=false and an empty insights array when the AI
   * insights feature is off or has no data for today (degraded gracefully —
   * Rules §9.11 / §8.4.8).
   *
   * @example
   * const pulse = await service.getTodaysPulse(workspaceId, '2026-06-18');
   */
  async getTodaysPulse(
    workspaceId: WorkspaceId,
    todayDate:   string,
  ): Promise<TodaysPulseCard> {
    const cacheKey = buildTodaysPulseCacheKey(workspaceId, todayDate);

    const cached = await getCached<TodaysPulseCard>(this.redis, cacheKey);
    if (cached !== null) return cached;

    let insights: TodayPulseRow[] = [];
    let aiAvailable = true;

    try {
      insights = await this.repo.selectTodayPulse(workspaceId, todayDate);
    } catch {
      // AI insights unavailable (e.g. table missing in a test env) — degrade.
      aiAvailable = false;
    }

    const card: TodaysPulseCard = {
      generated_at: new Date().toISOString(),
      insights,
      ai_available: aiAvailable,
    };

    await setCached(this.redis, cacheKey, card, TODAY_PULSE_TTL_S);
    return card;
  }

  /**
   * Returns true if the current wall-clock time in the workspace timezone
   * falls within business hours (07:00–19:00).  Used by the controller to
   * select the correct Redis TTL (Rules §10.4 / PRD §7.1).
   *
   * @example
   * const bh = service.isBusinessHours('America/New_York');
   * const ttl = resolveTtl(view, bh);
   */
  isBusinessHours(workspaceTz: string): boolean {
    const hour = DateTime.now().setZone(workspaceTz).hour;
    return hour >= 7 && hour < 19;
  }

  // ---------------------------------------------------------------------------
  // Private helpers
  // ---------------------------------------------------------------------------

  #expandDateRange(
    query:       DashboardQuery,
    workspaceTz: string,
  ): { dateFrom: string; dateTo: string } {
    // Explicit dates provided — already validated by Zod schema.
    if (query.date_from && query.date_to) {
      return { dateFrom: query.date_from, dateTo: query.date_to };
    }

    // Resolve preset (defaults to 'last_7_days' when nothing is supplied).
    const preset: RangePreset = query.preset ?? 'last_7_days';
    const now = DateTime.now().setZone(workspaceTz);
    const today = now.toISODate()!;

    switch (preset) {
      case 'today':
        return { dateFrom: today, dateTo: today };

      case 'last_7_days': {
        const from = now.minus({ days: 6 }).toISODate()!;
        return { dateFrom: from, dateTo: today };
      }

      case 'last_30_days': {
        const from = now.minus({ days: 29 }).toISODate()!;
        return { dateFrom: from, dateTo: today };
      }
    }
  }
}
