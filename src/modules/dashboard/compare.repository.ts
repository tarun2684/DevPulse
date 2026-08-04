/**
 * compare.repository.ts
 * PRD §7.5 — Comparative Views: database read layer.
 *
 * All queries read from pre-computed aggregates only (Rules §10.3):
 *   dev_daily_aggregates   — commits, lines, PRs, intent
 *   dev_weekly_aggregates  — consistency_score
 *   commit_context_scores  — CCS trend
 *   project_aggregates     — project velocity, PR health, intent
 *   workspaces             — working_days array
 *   holiday_calendar       — workspace holidays
 *   memberships + users    — developer names
 *   projects               — project names
 *
 * Consent is NOT checked here — the service layer holds ConsentGuard
 * and calls assertCanView() before any individual-data query.
 * Repositories return raw rows; the service projects and normalises.
 */

import type { Pool }        from 'pg';
import type { WorkspaceId, MembershipId } from '../../shared/types/branded.js';

// ---------------------------------------------------------------------------
// Row types
// ---------------------------------------------------------------------------

export interface WorkingDaysConfigRow {
  /** ISO weekday numbers, e.g. [1,2,3,4,5] */
  working_days: number[];
}

export interface HolidayRow {
  date: string; // YYYY-MM-DD
}

export interface DevAggregateRangeRow {
  membership_id:     MembershipId;
  total_commits:     number;
  lines_added:       number;
  lines_removed:     number;
  prs_opened:        number;
  prs_merged:        number;
  /** Averaged across rows in range */
  avg_consistency:   number | null;
  intent_distribution: Record<string, string>;
}

export interface CcsTrendRow {
  membership_id: MembershipId;
  date:          string;
  score:         number | null;
}

export interface DeveloperNameRow {
  membership_id: MembershipId;
  full_name:     string;
}

export interface ProjectAggregateRangeRow {
  project_id:               string;
  total_commits:            number;
  total_lines_changed:      number;
  prs_opened:               number;
  prs_merged:               number;
  avg_pr_cycle_time_seconds: number | null;
  active_contributors:      number;
  intent_distribution:      Record<string, string>;
}

export interface ProjectNameRow {
  project_id: string;
  name:       string;
}

// ---------------------------------------------------------------------------
// Repository
// ---------------------------------------------------------------------------

export class CompareRepository {
  constructor(private readonly db: Pool) {}

  /**
   * Fetch the workspace's configured working days (ISO weekday numbers).
   *
   * @example
   * const { working_days } = await repo.selectWorkingDays(workspaceId);
   */
  async selectWorkingDays(workspaceId: WorkspaceId): Promise<WorkingDaysConfigRow> {
    const { rows } = await this.db.query<WorkingDaysConfigRow>(
      `SELECT working_days FROM workspaces WHERE id = $1::uuid`,
      [workspaceId],
    );
    return rows[0] ?? { working_days: [1, 2, 3, 4, 5] };
  }

  /**
   * Fetch all holiday dates for the workspace in [dateFrom, dateTo].
   *
   * @example
   * const holidays = await repo.selectHolidays(workspaceId, '2026-06-01', '2026-06-18');
   */
  async selectHolidays(
    workspaceId: WorkspaceId,
    dateFrom:    string,
    dateTo:      string,
  ): Promise<HolidayRow[]> {
    const { rows } = await this.db.query<HolidayRow>(
      `SELECT date::text AS date
       FROM holiday_calendar
       WHERE workspace_id = $1::uuid
         AND date BETWEEN $2::date AND $3::date
       ORDER BY date ASC`,
      [workspaceId, dateFrom, dateTo],
    );
    return rows;
  }

  /**
   * Aggregate dev_daily_aggregates for a set of membership IDs in [from, to].
   * Returns one row per membership_id with summed commits/lines/PRs and
   * averaged consistency_score (from dev_weekly_aggregates).
   *
   * EXPLAIN: Index on (membership_id, date DESC) supports this scan per member.
   * Batched via ANY($1::uuid[]) — no N+1 (Rules §10.2).
   *
   * @example
   * const rows = await repo.selectDevAggregates(wsId, ['mid-1', 'mid-2'], '2026-06-01', '2026-06-18');
   */
  async selectDevAggregates(
    workspaceId:   WorkspaceId,
    membershipIds: MembershipId[],
    dateFrom:      string,
    dateTo:        string,
  ): Promise<DevAggregateRangeRow[]> {
    const { rows } = await this.db.query<DevAggregateRangeRow>(
      `WITH daily AS (
         SELECT
           dda.membership_id,
           SUM(dda.total_commits)::int                    AS total_commits,
           SUM(dda.lines_added)::int                      AS lines_added,
           SUM(dda.lines_removed)::int                    AS lines_removed,
           SUM(dda.prs_opened)::int                       AS prs_opened,
           SUM(dda.prs_merged)::int                       AS prs_merged,
           -- Roll up intent JSONB across all days: sum each key
           jsonb_object_agg(
             kv.key,
             SUM(kv.val::bigint)
           ) OVER (PARTITION BY dda.membership_id)        AS intent_raw
         FROM dev_daily_aggregates dda,
              jsonb_each_text(COALESCE(dda.intent_distribution, '{}')) AS kv(key, val)
         WHERE dda.workspace_id  = $1::uuid
           AND dda.membership_id = ANY($2::uuid[])
           AND dda.date BETWEEN $3::date AND $4::date
         GROUP BY dda.membership_id, kv.key
       ),
       daily_agg AS (
         SELECT
           membership_id,
           MAX(total_commits)     AS total_commits,
           MAX(lines_added)       AS lines_added,
           MAX(lines_removed)     AS lines_removed,
           MAX(prs_opened)        AS prs_opened,
           MAX(prs_merged)        AS prs_merged,
           MAX(intent_raw)        AS intent_distribution
         FROM daily
         GROUP BY membership_id
       ),
       weekly AS (
         SELECT
           membership_id,
           ROUND(AVG(consistency_score)::numeric, 2)::real AS avg_consistency
         FROM dev_weekly_aggregates
         WHERE workspace_id  = $1::uuid
           AND membership_id = ANY($2::uuid[])
           -- week_start falls within or overlaps the range
           AND week_start <= $4::date
           AND (week_start + 6) >= $3::date
         GROUP BY membership_id
       )
       SELECT
         da.membership_id,
         da.total_commits,
         da.lines_added,
         da.lines_removed,
         da.prs_opened,
         da.prs_merged,
         w.avg_consistency,
         COALESCE(da.intent_distribution, '{}') AS intent_distribution
       FROM daily_agg da
       LEFT JOIN weekly w USING (membership_id)`,
      [workspaceId, membershipIds, dateFrom, dateTo],
    );
    return rows;
  }

  /**
   * CCS trend: one row per (membership_id, date) in [from, to].
   * Used to build the score_trend array per developer.
   *
   * @example
   * const trend = await repo.selectCcsTrend(wsId, ['mid-1'], '2026-06-01', '2026-06-18');
   */
  async selectCcsTrend(
    workspaceId:   WorkspaceId,
    membershipIds: MembershipId[],
    dateFrom:      string,
    dateTo:        string,
  ): Promise<CcsTrendRow[]> {
    const { rows } = await this.db.query<CcsTrendRow>(
      `SELECT
         membership_id,
         date::text AS date,
         score
       FROM commit_context_scores
       WHERE workspace_id  = $1::uuid
         AND membership_id = ANY($2::uuid[])
         AND date BETWEEN $3::date AND $4::date
       ORDER BY membership_id, date ASC`,
      [workspaceId, membershipIds, dateFrom, dateTo],
    );
    return rows;
  }

  /**
   * Fetch full_name for a set of membership IDs.
   *
   * @example
   * const names = await repo.selectDeveloperNames(['mid-1', 'mid-2']);
   */
  async selectDeveloperNames(
    membershipIds: MembershipId[],
  ): Promise<DeveloperNameRow[]> {
    if (membershipIds.length === 0) return [];
    const { rows } = await this.db.query<DeveloperNameRow>(
      `SELECT m.id AS membership_id, u.full_name
       FROM memberships m
       JOIN users u ON u.id = m.user_id
       WHERE m.id = ANY($1::uuid[])`,
      [membershipIds],
    );
    return rows;
  }

  /**
   * Aggregate project_aggregates (daily rows) for a set of project IDs
   * in [from, to]. Returns one row per project_id.
   *
   * @example
   * const rows = await repo.selectProjectAggregates(wsId, ['proj-1', 'proj-2'], '2026-06-01', '2026-06-18');
   */
  async selectProjectAggregates(
    workspaceId: WorkspaceId,
    projectIds:  string[],
    dateFrom:    string,
    dateTo:      string,
  ): Promise<ProjectAggregateRangeRow[]> {
    const { rows } = await this.db.query<ProjectAggregateRangeRow>(
      `WITH intent_agg AS (
         SELECT
           pa.project_id,
           kv.key,
           SUM(kv.val::bigint) AS total
         FROM project_aggregates pa,
              jsonb_each_text(COALESCE(pa.intent_distribution, '{}')) AS kv(key, val)
         WHERE pa.workspace_id  = $1::uuid
           AND pa.project_id    = ANY($2::uuid[])
           AND pa.period_type   = 'daily'
           AND pa.period_start  BETWEEN $3::date AND $4::date
         GROUP BY pa.project_id, kv.key
       ),
       intent_obj AS (
         SELECT project_id,
                jsonb_object_agg(key, total) AS intent_distribution
         FROM intent_agg
         GROUP BY project_id
       )
       SELECT
         pa.project_id,
         SUM(pa.total_commits)::int            AS total_commits,
         SUM(pa.total_lines_changed)::int       AS total_lines_changed,
         SUM(pa.prs_opened)::int                AS prs_opened,
         SUM(pa.prs_merged)::int                AS prs_merged,
         ROUND(AVG(pa.avg_pr_cycle_time_seconds)
               FILTER (WHERE pa.avg_pr_cycle_time_seconds IS NOT NULL)
               ::numeric, 0)::int              AS avg_pr_cycle_time_seconds,
         -- max active_contributors across the range (not sum — avoids
         -- double-counting the same developer on multiple days)
         MAX(pa.active_contributors)::int       AS active_contributors,
         COALESCE(io.intent_distribution, '{}') AS intent_distribution
       FROM project_aggregates pa
       LEFT JOIN intent_obj io USING (project_id)
       WHERE pa.workspace_id  = $1::uuid
         AND pa.project_id    = ANY($2::uuid[])
         AND pa.period_type   = 'daily'
         AND pa.period_start  BETWEEN $3::date AND $4::date
       GROUP BY pa.project_id, io.intent_distribution`,
      [workspaceId, projectIds, dateFrom, dateTo],
    );
    return rows;
  }

  /**
   * Fetch project names for a set of project IDs.
   *
   * @example
   * const names = await repo.selectProjectNames(['proj-1', 'proj-2']);
   */
  async selectProjectNames(projectIds: string[]): Promise<ProjectNameRow[]> {
    if (projectIds.length === 0) return [];
    const { rows } = await this.db.query<ProjectNameRow>(
      `SELECT id AS project_id, name
       FROM projects
       WHERE id = ANY($1::uuid[])`,
      [projectIds],
    );
    return rows;
  }
}
