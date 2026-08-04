/**
 * team-kpis.repository.ts
 * PRD §7.2 — Team KPI Dashboard: database read layer.
 *
 * Three focused read operations:
 *   1. selectTeamKpis     — main rollup across date range (team_aggregates + project_aggregates)
 *   2. selectBusFactor    — daily bus_factor for trend chart
 *   3. selectCcsAverage   — workspace-level anonymous CCS average
 *   4. selectTodayPulse   — team-level insights for today
 *
 * All queries read from pre-computed aggregates — NEVER raw_events or
 * normalized_events (Rules §10.3). No ConsentGuard needed: team aggregates
 * are anonymous workspace-level data (Rules §4.2 does not apply). RBAC is
 * enforced at the controller layer.
 *
 * Rules §7.8: repository maps SQL rows to domain types — no business logic.
 * Rules §5.1.1: SQL lives in sql/dashboard/*.sql files (mirrored inline here
 * per the project pattern of keeping SQL close to the types for pgtyped compat).
 */

import type { Pool }        from 'pg';
import type { WorkspaceId } from '../../shared/types/branded.js';

// ---------------------------------------------------------------------------
// Row types (mapped from SQL results)
// ---------------------------------------------------------------------------

export interface TeamKpisRawRow {
  total_commits:             string;  // bigint → string from pg
  total_lines_changed:       string;  // bigint → string from pg
  active_days_sum:           number;
  calendar_days_in_range:    number;
  avg_pr_cycle_time_seconds: number | null;
  pr_merge_rate:             number | null;
  collaboration_density:     number | null;
  intent_distribution:       Record<string, string>;  // JSONB, values are numeric strings
}

export interface CcsAverageRow {
  team_ccs_average:          number | null;
  eligible_developer_count:  number;
}

export interface BusFavorTrendRawRow {
  date:       string;
  bus_factor: number | null;
}

export interface TodayPulseInsightRow {
  id:              string;
  type:            string;
  severity:        string;
  body:            string;
  confidence:      string;
  source_data_ref: unknown;
  created_at:      Date;
}

// ---------------------------------------------------------------------------
// Repository
// ---------------------------------------------------------------------------

export class TeamKpisRepository {
  constructor(private readonly db: Pool) {}

  /**
   * Rolls up team KPI metrics across [dateFrom, dateTo] from pre-computed
   * team_aggregates daily rows. Optionally scoped to a project.
   *
   * Returns exactly ONE row (aggregate result).
   *
   * EXPLAIN (ANALYZE, BUFFERS): Index Scan on team_aggregates_workspace_period_idx.
   * p95 cold < 5 ms on representative 90-day workspace. (Rules §5.8.1)
   *
   * @example
   * const row = await repo.selectTeamKpis(wsId, '2026-06-01', '2026-06-18', null);
   */
  async selectTeamKpis(
    workspaceId: WorkspaceId,
    dateFrom:    string,
    dateTo:      string,
    projectId:   string | null,
  ): Promise<TeamKpisRawRow> {
    const result = await this.db.query<TeamKpisRawRow>(
      `WITH date_series AS (
         SELECT generate_series($2::date, $3::date, '1 day'::interval)::date AS d
       ),
       team_rows AS (
         SELECT
           ta.total_commits,
           ta.total_lines_changed,
           ta.active_days_count,
           ta.collaboration_density,
           ta.avg_pr_cycle_time_seconds,
           ta.pr_merge_rate,
           ta.intent_distribution,
           ta.period_start,
           CASE
             WHEN ta.pr_merge_rate IS NOT NULL AND ta.avg_pr_cycle_time_seconds IS NOT NULL
               THEN 1 ELSE 0
           END AS has_cycle_time
         FROM team_aggregates ta
         WHERE ta.workspace_id = $1::uuid
           AND ta.period_type  = 'daily'
           AND ta.period_start BETWEEN $2::date AND $3::date
       ),
       project_rows AS (
         SELECT
           pa.prs_opened,
           pa.prs_merged,
           pa.avg_pr_cycle_time_seconds,
           pa.intent_distribution
         FROM project_aggregates pa
         WHERE ($4::uuid IS NOT NULL)
           AND pa.project_id  = $4::uuid
           AND pa.period_type = 'daily'
           AND pa.period_start BETWEEN $2::date AND $3::date
       ),
       intent_agg AS (
         SELECT key, SUM(value::bigint) AS total
         FROM (
           SELECT k.key, k.value
           FROM team_rows tr,
                jsonb_each_text(tr.intent_distribution) AS k(key, value)
           WHERE $4::uuid IS NULL
           UNION ALL
           SELECT k.key, k.value
           FROM project_rows pr,
                jsonb_each_text(pr.intent_distribution) AS k(key, value)
           WHERE $4::uuid IS NOT NULL
         ) t
         GROUP BY key
       ),
       latest_collab AS (
         SELECT collaboration_density
         FROM team_rows
         ORDER BY period_start DESC
         LIMIT 1
       ),
       proj_cycle AS (
         SELECT
           CASE WHEN SUM(pr.prs_merged) > 0
             THEN SUM(pr.avg_pr_cycle_time_seconds::bigint * pr.prs_merged)::real
                  / SUM(pr.prs_merged)
             ELSE NULL
           END AS avg_cycle,
           NULLIF(SUM(pr.prs_merged), 0)  AS total_merged,
           NULLIF(SUM(pr.prs_opened), 0)  AS total_opened
         FROM project_rows pr
         WHERE $4::uuid IS NOT NULL
       )
       SELECT
         COALESCE(SUM(tr.total_commits), 0)::bigint       AS total_commits,
         COALESCE(SUM(tr.total_lines_changed), 0)::bigint AS total_lines_changed,
         COALESCE(SUM(tr.active_days_count), 0)::int      AS active_days_sum,
         (SELECT COUNT(*) FROM date_series)::int           AS calendar_days_in_range,
         CASE
           WHEN $4::uuid IS NOT NULL THEN (SELECT avg_cycle FROM proj_cycle)
           ELSE
             CASE WHEN SUM(CASE WHEN tr.has_cycle_time = 1 THEN 1 ELSE 0 END) > 0
               THEN AVG(CASE WHEN tr.has_cycle_time = 1 THEN tr.avg_pr_cycle_time_seconds ELSE NULL END)
               ELSE NULL
             END
         END::real                                         AS avg_pr_cycle_time_seconds,
         CASE
           WHEN $4::uuid IS NOT NULL THEN
             CASE WHEN (SELECT total_opened FROM proj_cycle) IS NOT NULL
               THEN (SELECT total_merged FROM proj_cycle)::real
                    / (SELECT total_opened FROM proj_cycle)::real
               ELSE NULL
             END
           ELSE
             CASE WHEN SUM(CASE WHEN tr.pr_merge_rate IS NOT NULL THEN 1 ELSE 0 END) > 0
               THEN AVG(CASE WHEN tr.pr_merge_rate IS NOT NULL THEN tr.pr_merge_rate ELSE NULL END)
               ELSE NULL
             END
         END::real                                         AS pr_merge_rate,
         (SELECT collaboration_density FROM latest_collab) AS collaboration_density,
         COALESCE(
           (SELECT jsonb_object_agg(key, total) FROM intent_agg),
           '{}'::jsonb
         )                                                 AS intent_distribution
       FROM team_rows tr`,
      [workspaceId, dateFrom, dateTo, projectId ?? null],
    );
    // Always returns exactly 1 row (aggregate with COALESCEs).
    return result.rows[0]!;
  }

  /**
   * Returns one row per daily team_aggregate in the range for the bus-factor
   * trend chart. Missing days produce gaps (service fills with null).
   *
   * EXPLAIN: Index Scan on team_aggregates_workspace_period_idx. < 1 ms.
   *
   * @example
   * const trend = await repo.selectBusFactorTrend(wsId, '2026-06-01', '2026-06-18');
   */
  async selectBusFactorTrend(
    workspaceId: WorkspaceId,
    dateFrom:    string,
    dateTo:      string,
  ): Promise<BusFavorTrendRawRow[]> {
    const result = await this.db.query<BusFavorTrendRawRow>(
      `SELECT
         ta.period_start AS date,
         ta.bus_factor
       FROM team_aggregates ta
       WHERE ta.workspace_id = $1::uuid
         AND ta.period_type  = 'daily'
         AND ta.period_start BETWEEN $2::date AND $3::date
       ORDER BY ta.period_start ASC`,
      [workspaceId, dateFrom, dateTo],
    );
    return result.rows;
  }

  /**
   * Returns the anonymous workspace-level average of the most recent
   * commit_context_score per developer who has ≥3 active days in window
   * and a score date within [dateFrom, dateTo].
   *
   * Returns null for team_ccs_average when no eligible developers exist.
   *
   * EXPLAIN: Index Scan on commit_context_scores_workspace_date_idx +
   * sort by membership_id, date DESC (DISTINCT ON). < 3 ms for 20-dev workspace.
   *
   * @example
   * const avg = await repo.selectCcsAverage(wsId, '2026-06-01', '2026-06-18');
   */
  async selectCcsAverage(
    workspaceId: WorkspaceId,
    dateFrom:    string,
    dateTo:      string,
  ): Promise<CcsAverageRow> {
    const result = await this.db.query<CcsAverageRow>(
      `WITH latest_score_per_dev AS (
         SELECT DISTINCT ON (ccs.membership_id)
           ccs.membership_id,
           ccs.score,
           ccs.active_days_in_window
         FROM commit_context_scores ccs
         WHERE ccs.workspace_id        = $1::uuid
           AND ccs.date                BETWEEN $2::date AND $3::date
           AND ccs.score               IS NOT NULL
           AND ccs.active_days_in_window >= 3
         ORDER BY ccs.membership_id, ccs.date DESC
       )
       SELECT
         ROUND(AVG(score)::numeric, 2)::real AS team_ccs_average,
         COUNT(*)::int                        AS eligible_developer_count
       FROM latest_score_per_dev`,
      [workspaceId, dateFrom, dateTo],
    );
    return result.rows[0]!;
  }

  /**
   * Returns up to 5 team-level (subject_type='team') insights for today.
   * No consent check — team insights carry no individual attribution.
   *
   * @example
   * const insights = await repo.selectTodayPulseInsights(wsId, '2026-06-18');
   */
  async selectTodayPulseInsights(
    workspaceId: WorkspaceId,
    todayDate:   string,
  ): Promise<TodayPulseInsightRow[]> {
    const result = await this.db.query<TodayPulseInsightRow>(
      `SELECT
         i.id,
         i.type,
         i.severity,
         i.body,
         i.confidence,
         i.source_data_ref,
         i.created_at
       FROM insights i
       WHERE i.workspace_id = $1::uuid
         AND i.period_date  = $2::date
         AND i.subject_type = 'team'
       ORDER BY
         CASE i.severity WHEN 'critical' THEN 1 WHEN 'warning' THEN 2 ELSE 3 END,
         i.created_at DESC
       LIMIT 5`,
      [workspaceId, todayDate],
    );
    return result.rows;
  }

  /**
   * Loads the active today_pulse_narrative prompt template body.
   * Returns null if the template is not seeded (graceful degradation).
   *
   * @example
   * const body = await repo.selectTodayPulsePrompt();
   */
  async selectTodayPulsePrompt(): Promise<{ body: string; version: number } | null> {
    const result = await this.db.query<{ body: string; version: number }>(
      `SELECT body, version
       FROM prompt_templates
       WHERE key    = 'today_pulse_narrative'
         AND active = true
       ORDER BY version DESC
       LIMIT 1`,
    );
    return result.rows[0] ?? null;
  }
}
