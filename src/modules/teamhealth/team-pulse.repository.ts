/**
 * TeamPulseRepository — SQL adapter for the team_pulse_snapshots table
 * and the source queries the worker needs to compute each snapshot.
 *
 * Rules §7.8 — repositories map between SQL rows and domain types, no
 * business logic. All SQL lives in .sql files (Rules §5.1.1).
 * No ORM — raw pg client (Rules §5, core tenet 3).
 *
 * No Consent Guard needed — team_pulse_snapshots contains only aggregate
 * data. No individual identifiers appear in any query here (PRD §15.1,
 * Rules §4.10.1 — default to most restrictive; this surface is inherently
 * aggregate so consent is not the gating mechanism — RBAC is).
 */

import type { Pool } from 'pg';
import type { WorkspaceId } from '../../shared/types/branded.js';

// ---------------------------------------------------------------------------
// Row types (mirror SQL column types — pgtyped would generate these)
// ---------------------------------------------------------------------------

export interface TeamPulseSnapshotRow {
  workspace_id:           string;
  period_start:           string;   // DATE → 'YYYY-MM-DD'
  energy_score:           number;
  energy_band:            string;
  cycle_time_p50_seconds: number | null;
  cycle_time_p90_seconds: number | null;
  throughput_commits:     number;
  throughput_merges:      number;
  throughput_variation:   number | null;
  wip_open_prs:           number;
  wip_growth_direction:   string | null;
  computed_at:            Date;
  created_at:             Date;
  updated_at:             Date;
}

export interface TeamAggregateForPulseRow {
  period_start:              string;
  total_commits:             number;
  total_lines_changed:       number;
  active_members_count:      number;
  inactive_members_count:    number;
  collaboration_density:     number | null;
  avg_pr_cycle_time_seconds: number | null;
  pr_merge_rate:             number | null;
  computed_at:               Date;
}

export interface CycleTimePercentilesRow {
  p50_seconds: number | null;
  p90_seconds: number | null;
}

export interface UpsertTeamPulseSnapshotParams {
  workspaceId:           WorkspaceId;
  periodStart:           string;   // 'YYYY-MM-DD' — Monday of the ISO week
  energyScore:           number;
  energyBand:            string;
  cycleTimeP50Seconds:   number | null;
  cycleTimeP90Seconds:   number | null;
  throughputCommits:     number;
  throughputMerges:      number;
  throughputVariation:   number | null;
  wipOpenPrs:            number;
  wipGrowthDirection:    string | null;
}

// ---------------------------------------------------------------------------
// Repository
// ---------------------------------------------------------------------------

export class TeamPulseRepository {
  constructor(private readonly pool: Pool) {}

  /**
   * Fetches snapshots for a workspace within a date range (inclusive).
   * Ordered period_start ASC for chart rendering.
   *
   * @example
   * const rows = await repo.findRange(wsId, '2026-05-18', '2026-07-13');
   */
  async findRange(
    workspaceId: WorkspaceId,
    fromDate: string,
    toDate: string,
  ): Promise<TeamPulseSnapshotRow[]> {
    const sql = `
      SELECT
        workspace_id,
        period_start::text,
        energy_score,
        energy_band,
        cycle_time_p50_seconds,
        cycle_time_p90_seconds,
        throughput_commits,
        throughput_merges,
        throughput_variation,
        wip_open_prs,
        wip_growth_direction,
        computed_at,
        created_at,
        updated_at
      FROM team_pulse_snapshots
      WHERE workspace_id = $1::uuid
        AND period_start >= $2::date
        AND period_start <= $3::date
      ORDER BY period_start ASC
    `;
    const result = await this.pool.query<TeamPulseSnapshotRow>(sql, [
      workspaceId,
      fromDate,
      toDate,
    ]);
    return result.rows;
  }

  /**
   * Idempotent UPSERT — safe to replay (Rules §12.3).
   *
   * @example
   * await repo.upsert({ workspaceId, periodStart: '2026-07-07', energyScore: 74.2, ... });
   */
  async upsert(params: UpsertTeamPulseSnapshotParams): Promise<void> {
    const sql = `
      INSERT INTO team_pulse_snapshots (
        workspace_id, period_start,
        energy_score, energy_band,
        cycle_time_p50_seconds, cycle_time_p90_seconds,
        throughput_commits, throughput_merges, throughput_variation,
        wip_open_prs, wip_growth_direction,
        computed_at
      )
      VALUES (
        $1::uuid, $2::date,
        $3::real, $4::text,
        $5::integer, $6::integer,
        $7::integer, $8::integer, $9::real,
        $10::integer, $11::text,
        now()
      )
      ON CONFLICT (workspace_id, period_start) DO UPDATE
        SET energy_score            = EXCLUDED.energy_score,
            energy_band             = EXCLUDED.energy_band,
            cycle_time_p50_seconds  = EXCLUDED.cycle_time_p50_seconds,
            cycle_time_p90_seconds  = EXCLUDED.cycle_time_p90_seconds,
            throughput_commits      = EXCLUDED.throughput_commits,
            throughput_merges       = EXCLUDED.throughput_merges,
            throughput_variation    = EXCLUDED.throughput_variation,
            wip_open_prs            = EXCLUDED.wip_open_prs,
            wip_growth_direction    = EXCLUDED.wip_growth_direction,
            computed_at             = EXCLUDED.computed_at,
            updated_at              = now()
    `;
    await this.pool.query(sql, [
      params.workspaceId,
      params.periodStart,
      params.energyScore,
      params.energyBand,
      params.cycleTimeP50Seconds,
      params.cycleTimeP90Seconds,
      params.throughputCommits,
      params.throughputMerges,
      params.throughputVariation,
      params.wipOpenPrs,
      params.wipGrowthDirection,
    ]);
  }

  /**
   * Fetches the 5 most-recent weekly team_aggregates rows for a workspace
   * ending at periodStart (inclusive). Used by the worker to compute the
   * 4-week rolling baseline for the activity_level sub-score.
   *
   * Returns 0–5 rows ordered period_start DESC (index 0 = target week).
   */
  async findTeamAggregatesForPulse(
    workspaceId: WorkspaceId,
    periodStart: string,
  ): Promise<TeamAggregateForPulseRow[]> {
    const sql = `
      SELECT
        period_start::text,
        total_commits,
        total_lines_changed,
        active_members_count,
        inactive_members_count,
        collaboration_density,
        avg_pr_cycle_time_seconds,
        pr_merge_rate,
        computed_at
      FROM team_aggregates
      WHERE workspace_id = $1::uuid
        AND period_type  = 'weekly'
        AND period_start <= $2::date
      ORDER BY period_start DESC
      LIMIT 5
    `;
    const result = await this.pool.query<TeamAggregateForPulseRow>(sql, [
      workspaceId,
      periodStart,
    ]);
    return result.rows;
  }

  /**
   * Computes p50 / p90 of cycle_time_seconds for PRs merged within the
   * period, using PostgreSQL percentile_cont() (Rules §10.3 — never
   * recompute from raw_events at request time; worker pre-computes this).
   *
   * periodStartUtc / periodEndUtc are UTC TIMESTAMPTZ boundaries derived
   * by the worker from the workspace-local period dates + timezone.
   */
  async findCycleTimePercentiles(
    workspaceId: WorkspaceId,
    periodStartUtc: Date,
    periodEndUtc: Date,
  ): Promise<CycleTimePercentilesRow> {
    const sql = `
      SELECT
        percentile_cont(0.5) WITHIN GROUP (ORDER BY cycle_time_seconds)::INTEGER AS p50_seconds,
        percentile_cont(0.9) WITHIN GROUP (ORDER BY cycle_time_seconds)::INTEGER AS p90_seconds
      FROM pull_requests
      WHERE workspace_id       = $1::uuid
        AND state              = 'merged'
        AND merged_at          >= $2::timestamptz
        AND merged_at          <  $3::timestamptz
        AND cycle_time_seconds IS NOT NULL
    `;
    const result = await this.pool.query<CycleTimePercentilesRow>(sql, [
      workspaceId,
      periodStartUtc.toISOString(),
      periodEndUtc.toISOString(),
    ]);
    // percentile_cont always returns exactly one row (NULLs when no data)
    return result.rows[0] ?? { p50_seconds: null, p90_seconds: null };
  }

  /**
   * Fetches the 7 daily team_aggregate rows for the ISO week starting on
   * periodStart. Used to compute the CV of daily commits (consistency score).
   * Returns 0–7 rows; gaps mean zero-activity days for those dates.
   */
  async findDailyTeamAggregatesForWeek(
    workspaceId: WorkspaceId,
    periodStart: string,
  ): Promise<{ period_start: string; total_commits: number }[]> {
    const sql = `
      SELECT period_start::text, total_commits
      FROM team_aggregates
      WHERE workspace_id  = $1::uuid
        AND period_type   = 'daily'
        AND period_start  >= $2::date
        AND period_start  <= ($2::date + INTERVAL '6 days')::date
      ORDER BY period_start ASC
    `;
    const result = await this.pool.query<{ period_start: string; total_commits: number }>(sql, [
      workspaceId,
      periodStart,
    ]);
    return result.rows;
  }

  /**
   * Counts PRs that were merged within the UTC period boundaries.
   * Used for throughput_merges in the snapshot.
   */
  async countMergesInPeriod(
    workspaceId:    WorkspaceId,
    periodStartUtc: Date,
    periodEndUtc:   Date,
  ): Promise<number> {
    const sql = `
      SELECT COUNT(*)::INTEGER AS merge_count
      FROM pull_requests
      WHERE workspace_id = $1::uuid
        AND state        = 'merged'
        AND merged_at   >= $2::timestamptz
        AND merged_at   <  $3::timestamptz
    `;
    const result = await this.pool.query<{ merge_count: number }>(sql, [
      workspaceId,
      periodStartUtc.toISOString(),
      periodEndUtc.toISOString(),
    ]);
    return result.rows[0]?.merge_count ?? 0;
  }

  /**
   * Counts open PRs for the workspace as of a given UTC instant.
   * Called twice per snapshot: at period start and period end.
   * Used to derive wip_open_prs (end value) and wip_growth_direction
   * (start vs end comparison).
   */
  async countOpenPrsAsOf(
    workspaceId: WorkspaceId,
    asOf: Date,
  ): Promise<number> {
    const sql = `
      SELECT COUNT(*)::INTEGER AS open_pr_count
      FROM pull_requests
      WHERE workspace_id  = $1::uuid
        AND opened_at    <= $2::timestamptz
        AND (merged_at    IS NULL OR merged_at > $2::timestamptz)
        AND (closed_at    IS NULL OR closed_at > $2::timestamptz)
    `;
    const result = await this.pool.query<{ open_pr_count: number }>(sql, [
      workspaceId,
      asOf.toISOString(),
    ]);
    return result.rows[0]?.open_pr_count ?? 0;
  }
}
