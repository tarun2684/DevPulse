/**
 * TeamPulseService — two responsibilities:
 *
 *   1. computeSnapshot()  — called by the BullMQ worker; sources data from
 *      Module 3 aggregates + pull_requests, computes the energy score and all
 *      sub-metrics, then persists via TeamPulseRepository.upsert().
 *
 *   2. getRange()         — called by the controller; reads pre-computed
 *      snapshots from the DB (or Redis cache), applies no consent guard
 *      (inherently aggregate data — Rules §4.10.1, PRD §15.1).
 *
 * Energy score formula (PRD §15.1):
 *
 *   activity_level  (40%) — commits_this_week / 4-week rolling mean,
 *     normalised to 0–100 where 100 = 2× the baseline and 50 = baseline.
 *     Capped at 100. If no baseline (< 2 prior weeks), uses commits alone
 *     normalised against a fixed reference of 20 commits/week.
 *
 *   consistency     (30%) — inverse of the coefficient of variation (CV) of
 *     daily commits across the 7 days of the week.  CV = stddev / mean.
 *     score = clamp(100 - CV * 100, 0, 100).  When mean = 0 (no commits),
 *     score = 0.  A perfectly flat distribution gives CV = 0 → score = 100.
 *
 *   collaboration   (30%) — collaboration_density_this_week normalised against
 *     a target of (team_size - 1) * 0.5 unique cross-member review pairs.
 *     score = clamp((density / target) * 100, 0, 100).
 *     team_size = active_members_count + inactive_members_count.
 *     When team_size <= 1 or target <= 0, score = 0 (no review relationships
 *     possible).
 *
 *   energy_band: 0–25 low | 25–50 moderate | 50–75 high | 75–100 very_high.
 *
 * Weights are code-level constants — NOT workspace-configurable (PRD §15.1).
 *
 * Rules §7.7 — services orchestrate repositories. No SQL here.
 * Rules §5.4.3 — no DB calls inside a transaction; UPSERT is a single atomic
 *   statement executed outside any transaction wrapper.
 */

import { DateTime } from 'luxon';
import type { TeamPulseRepository, TeamAggregateForPulseRow } from './team-pulse.repository.js';
import type { TeamPulseSnapshot } from './team-pulse.schemas.js';
import type { WorkspaceId } from '../../shared/types/branded.js';

// ---------------------------------------------------------------------------
// Energy score weights (code-level constants, not configurable — PRD §15.1)
// ---------------------------------------------------------------------------

const WEIGHT_ACTIVITY      = 0.40;
const WEIGHT_CONSISTENCY   = 0.30;
const WEIGHT_COLLABORATION = 0.30;

/** Reference commits/week used when there is insufficient rolling baseline. */
const FALLBACK_BASELINE_COMMITS = 20;

/** WIP growth thresholds — PRD §15.1. */
const WIP_GROWTH_THRESHOLD  = 0.20;  // > +20% → growing
const WIP_SHRINK_THRESHOLD  = -0.20; // < -20% → shrinking

// ---------------------------------------------------------------------------
// Cache interface (implemented in Redis layer — injected for testability)
// ---------------------------------------------------------------------------

export interface TeamPulseCache {
  get(key: string): Promise<TeamPulseSnapshot[] | null>;
  set(key: string, value: TeamPulseSnapshot[], ttlSeconds: number): Promise<void>;
}

// ---------------------------------------------------------------------------
// Service
// ---------------------------------------------------------------------------

export class TeamPulseService {
  constructor(
    private readonly repo:   TeamPulseRepository,
    private readonly cache:  TeamPulseCache,
  ) {}

  // ── Read path (controller) ────────────────────────────────────────────────

  /**
   * Returns snapshots in [fromDate, toDate] for the workspace.
   * Serves from Redis cache (TTL 5 min) on warm path; falls back to DB.
   *
   * No consent guard — inherently aggregate (Rules §4.10.1, PRD §15.1).
   *
   * @example
   * const { snapshots, latest_summary } = await service.getRange(wsId, '2026-06-30', '2026-07-13');
   */
  async getRange(
    workspaceId: WorkspaceId,
    fromDate: string,
    toDate: string,
  ): Promise<{ snapshots: TeamPulseSnapshot[]; latest_summary: TeamPulseSnapshot | null }> {
    const cacheKey = `team_pulse:${workspaceId}:${fromDate}:${toDate}`;

    const cached = await this.cache.get(cacheKey);
    if (cached !== null) {
      return {
        snapshots:      cached,
        latest_summary: cached.length > 0 ? cached[cached.length - 1]! : null,
      };
    }

    const rows = await this.repo.findRange(workspaceId, fromDate, toDate);

    const snapshots: TeamPulseSnapshot[] = rows.map((row) => ({
      period_start:            row.period_start,
      energy_score:            row.energy_score,
      energy_band:             row.energy_band as TeamPulseSnapshot['energy_band'],
      cycle_time_p50_seconds:  row.cycle_time_p50_seconds,
      cycle_time_p90_seconds:  row.cycle_time_p90_seconds,
      throughput_commits:      row.throughput_commits,
      throughput_merges:       row.throughput_merges,
      throughput_variation:    row.throughput_variation,
      wip_open_prs:            row.wip_open_prs,
      wip_growth_direction:    row.wip_growth_direction as TeamPulseSnapshot['wip_growth_direction'],
      computed_at:             row.computed_at.toISOString(),
    }));

    // TTL 5 minutes — short because Monday-morning workers update frequently
    await this.cache.set(cacheKey, snapshots, 300);

    return {
      snapshots,
      latest_summary: snapshots.length > 0 ? snapshots[snapshots.length - 1]! : null,
    };
  }

  // ── Compute path (worker) ─────────────────────────────────────────────────

  /**
   * Computes and persists one team_pulse_snapshot for the completed ISO week
   * whose Monday is `periodStart` (workspace-local date string 'YYYY-MM-DD').
   *
   * `workspaceTimezone` is the IANA timezone string from workspace settings.
   * It is used to convert workspace-local period boundaries to UTC for the
   * pull_requests timestamp queries.
   *
   * Idempotent — safe to re-run (UPSERT via ON CONFLICT).
   *
   * @example
   * await service.computeSnapshot(wsId, '2026-07-07', 'America/New_York');
   */
  async computeSnapshot(
    workspaceId:       WorkspaceId,
    periodStart:       string,
    workspaceTimezone: string,
  ): Promise<void> {
    const periodStartDt = DateTime.fromISO(periodStart, { zone: workspaceTimezone });
    // Period is Mon–Sun inclusive (7 days)
    const periodEndDt   = periodStartDt.plus({ days: 6 }).endOf('day');

    const periodStartUtc = periodStartDt.toUTC().toJSDate();
    const periodEndUtc   = periodEndDt.toUTC().toJSDate();

    // ── Source data (parallel — independent queries) ──────────────────────
    const [aggregateRows, cycleTime, wipStart, wipEnd] = await Promise.all([
      this.repo.findTeamAggregatesForPulse(workspaceId, periodStart),
      this.repo.findCycleTimePercentiles(workspaceId, periodStartUtc, periodEndUtc),
      this.repo.countOpenPrsAsOf(workspaceId, periodStartUtc),
      this.repo.countOpenPrsAsOf(workspaceId, periodEndUtc),
    ]);

    // ── Throughput ────────────────────────────────────────────────────────
    const targetWeek = aggregateRows[0];
    const throughputCommits = targetWeek?.total_commits ?? 0;

    const [throughputMergesActual, dailyRows] = await Promise.all([
      this.repo.countMergesInPeriod(workspaceId, periodStartUtc, periodEndUtc),
      this.repo.findDailyTeamAggregatesForWeek(workspaceId, periodStart),
    ]);

    // ── Throughput variation (CV of daily commits) ────────────────────────
    const dailyCommits      = dailyRows.map((r) => r.total_commits);
    const cv                = computeDailyCV(dailyCommits);
    const throughputVariation = cv;

    // ── Energy score ──────────────────────────────────────────────────────
    const teamSize = (targetWeek?.active_members_count ?? 0)
                   + (targetWeek?.inactive_members_count ?? 0);

    const activityScore      = computeActivityScore(throughputCommits, aggregateRows);
    const consistencyScore   = computeConsistencyScore(cv);
    const collaborationScore = computeCollaborationScore(
      targetWeek?.collaboration_density ?? null,
      teamSize,
    );

    const energyScore = clamp(
      activityScore     * WEIGHT_ACTIVITY
      + consistencyScore  * WEIGHT_CONSISTENCY
      + collaborationScore * WEIGHT_COLLABORATION,
      0,
      100,
    );

    const energyBand = deriveEnergyBand(energyScore);

    // ── WIP growth direction ──────────────────────────────────────────────
    const wipGrowthDirection = deriveWipGrowthDirection(wipStart, wipEnd);

    // ── Persist (idempotent UPSERT) ───────────────────────────────────────
    await this.repo.upsert({
      workspaceId,
      periodStart,
      energyScore:          Math.round(energyScore * 10) / 10,  // 1 decimal
      energyBand,
      cycleTimeP50Seconds:  cycleTime.p50_seconds,
      cycleTimeP90Seconds:  cycleTime.p90_seconds,
      throughputCommits,
      throughputMerges:     throughputMergesActual,
      throughputVariation:  throughputVariation !== null
        ? Math.round(throughputVariation * 1000) / 1000
        : null,
      wipOpenPrs:           wipEnd,
      wipGrowthDirection,
    });
  }

}

// ---------------------------------------------------------------------------
// Pure computation helpers (exported for unit-testing without DB)
// ---------------------------------------------------------------------------

/**
 * Activity level sub-score (0–100).
 * = clamp((commitsThisWeek / rollingMean) * 50, 0, 100)
 * where 50 = baseline (1× mean) and 100 = 2× mean.
 */
export function computeActivityScore(
  commitsThisWeek: number,
  aggregateRows:   TeamAggregateForPulseRow[],
): number {
  // Prior 4 weeks = rows index 1..4 (index 0 is the target week itself)
  const priorRows  = aggregateRows.slice(1, 5);
  const baseline   = priorRows.length >= 2
    ? priorRows.reduce((sum, r) => sum + r.total_commits, 0) / priorRows.length
    : FALLBACK_BASELINE_COMMITS;

  if (baseline <= 0) return commitsThisWeek > 0 ? 50 : 0;
  return clamp((commitsThisWeek / baseline) * 50, 0, 100);
}

/**
 * Consistency sub-score (0–100).
 * Takes the pre-computed CV (stddev/mean of daily commits).
 * score = clamp(100 - CV * 100, 0, 100).
 * cv=null (no commits) → score 0.
 */
export function computeConsistencyScore(cv: number | null): number {
  if (cv === null) return 0;
  return clamp(100 - cv * 100, 0, 100);
}

/**
 * Collaboration sub-score (0–100).
 * = clamp((density / target) * 100, 0, 100)
 * target = (teamSize - 1) * 0.5
 */
export function computeCollaborationScore(
  density:  number | null,
  teamSize: number,
): number {
  if (density === null || density === 0) return 0;
  if (teamSize <= 1) return 0;
  const target = (teamSize - 1) * 0.5;
  if (target <= 0) return 0;
  return clamp((density / target) * 100, 0, 100);
}

/**
 * Computes CV from an array of daily commit counts.
 * Exported so the worker can call it with the 7 daily aggregate rows.
 */
export function computeDailyCV(dailyCommits: number[]): number | null {
  if (dailyCommits.length === 0) return null;
  const mean = dailyCommits.reduce((s, v) => s + v, 0) / dailyCommits.length;
  if (mean === 0) return null;
  const variance = dailyCommits.reduce((s, v) => s + (v - mean) ** 2, 0) / dailyCommits.length;
  return Math.sqrt(variance) / mean;
}

export function deriveEnergyBand(score: number): 'low' | 'moderate' | 'high' | 'very_high' {
  if (score < 25) return 'low';
  if (score < 50) return 'moderate';
  if (score < 75) return 'high';
  return 'very_high';
}

export function deriveWipGrowthDirection(
  wipStart: number,
  wipEnd:   number,
): 'growing' | 'stable' | 'shrinking' | null {
  if (wipStart === 0 && wipEnd === 0) return null;
  if (wipStart === 0) return 'growing';
  const change = (wipEnd - wipStart) / wipStart;
  if (change > WIP_GROWTH_THRESHOLD)  return 'growing';
  if (change < WIP_SHRINK_THRESHOLD)  return 'shrinking';
  return 'stable';
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}
