/**
 * project-kpis.repository.ts
 * PRD §7.4 — Project KPI Dashboard: database read layer.
 *
 * All queries read from pre-computed aggregates (project_aggregates,
 * dev_daily_aggregates, commit_context_scores) or from first-class entity
 * tables (pull_requests, commits through project_repos).
 *
 * NEVER reads raw_events or normalized_events at request time (Rules §10.3).
 *
 * Consent is NOT applied here — the service layer holds the ConsentGuard
 * and calls ConsentGuard.buildDecisionMap() before projecting results.
 * Repositories return all contributor data; the service redacts (Rules §7.8).
 */

import type { Pool }         from 'pg';
import type { WorkspaceId }  from '../../shared/types/branded.js';
import type { MembershipId } from '../../shared/types/branded.js';

// ---------------------------------------------------------------------------
// Row types
// ---------------------------------------------------------------------------

export interface CommitVelocityRow {
  date:         string;
  commit_count: number;
}

export interface ContributorActivityRow {
  membership_id:  MembershipId;
  date:           string;
  commit_count:   number;
  lines_changed:  number;
}

export interface PrCycleTimeTrendRow {
  date:                   string;
  avg_cycle_time_seconds: number | null;
}

export interface OpenPrRow {
  id:                   string;
  title:                string;
  repository_id:        string;
  author_membership_id: MembershipId | null;
  opened_at:            Date;
  age_days:             number;
}

export interface LinesByContributorRow {
  membership_id:       MembershipId;
  total_lines_changed: string; // bigint → string from pg
}

export interface CcsAggregateRow {
  project_ccs_average:       number | null;
  eligible_developer_count:  number;
}

export interface InactiveDaysRow {
  inactive_days_count: number;
}

export interface FileHeatmapRow {
  file_heatmap: Record<string, Record<string, number>>;
}

export interface IntentRollupRow {
  intent_distribution: Record<string, string>;
}

export interface ProjectMemberRow {
  membership_id: MembershipId;
}

// ---------------------------------------------------------------------------
// Repository
// ---------------------------------------------------------------------------

export class ProjectKpisRepository {
  constructor(private readonly db: Pool) {}

  /**
   * Daily commit counts for the commit velocity chart.
   * Gap-fills with 0 for days with no project_aggregates row.
   *
   * EXPLAIN: generate_series LEFT JOIN project_aggregates index scan. < 2 ms.
   *
   * @example
   * const rows = await repo.selectCommitVelocity(projId, '2026-06-01', '2026-06-18');
   */
  async selectCommitVelocity(
    projectId: string,
    dateFrom:  string,
    dateTo:    string,
  ): Promise<CommitVelocityRow[]> {
    const { rows } = await this.db.query<CommitVelocityRow>(
      `WITH date_series AS (
         SELECT generate_series($2::date, $3::date, '1 day'::interval)::date AS d
       )
       SELECT
         ds.d::text                          AS date,
         COALESCE(pa.total_commits, 0)::int  AS commit_count
       FROM date_series ds
       LEFT JOIN project_aggregates pa
         ON pa.project_id   = $1::uuid
        AND pa.period_type  = 'daily'
        AND pa.period_start = ds.d
       ORDER BY ds.d ASC`,
      [projectId, dateFrom, dateTo],
    );
    return rows;
  }

  /**
   * Per-membership, per-day commit + lines counts scoped to project repos.
   * Sparse — only days with actual activity. Service fills gaps.
   *
   * EXPLAIN: Index Scan on dev_daily_aggregates(workspace_id, date) + join.
   * < 5 ms for 90-day range.
   *
   * @example
   * const rows = await repo.selectContributorActivity(wsId, projId, '2026-06-01', '2026-06-18');
   */
  async selectContributorActivity(
    workspaceId: WorkspaceId,
    projectId:   string,
    dateFrom:    string,
    dateTo:      string,
  ): Promise<ContributorActivityRow[]> {
    const { rows } = await this.db.query<ContributorActivityRow>(
      `WITH project_repo_ids AS (
         SELECT repository_id FROM project_repos WHERE project_id = $2::uuid
       ),
       project_member_activity AS (
         SELECT
           dda.membership_id,
           dda.date,
           COUNT(c.id)::int                              AS commit_count,
           COALESCE(SUM(c.lines_added + c.lines_removed), 0)::int AS lines_changed
         FROM dev_daily_aggregates dda
         JOIN commits c
           ON c.workspace_id         = dda.workspace_id
          AND c.author_membership_id = dda.membership_id
          AND c.repository_id IN (SELECT repository_id FROM project_repo_ids)
          AND c.committed_at::date   = dda.date
         WHERE dda.workspace_id = $1::uuid
           AND dda.date BETWEEN $3::date AND $4::date
         GROUP BY dda.membership_id, dda.date
       )
       SELECT membership_id, date::text, commit_count, lines_changed
       FROM project_member_activity
       WHERE commit_count > 0
       ORDER BY date ASC, membership_id ASC`,
      [workspaceId, projectId, dateFrom, dateTo],
    );
    return rows;
  }

  /**
   * Daily avg PR cycle time for the cycle time trend chart.
   *
   * @example
   * const rows = await repo.selectPrCycleTimeTrend(projId, '2026-06-01', '2026-06-18');
   */
  async selectPrCycleTimeTrend(
    projectId: string,
    dateFrom:  string,
    dateTo:    string,
  ): Promise<PrCycleTimeTrendRow[]> {
    const { rows } = await this.db.query<PrCycleTimeTrendRow>(
      `WITH date_series AS (
         SELECT generate_series($2::date, $3::date, '1 day'::interval)::date AS d
       )
       SELECT
         ds.d::text                AS date,
         pa.avg_pr_cycle_time_seconds AS avg_cycle_time_seconds
       FROM date_series ds
       LEFT JOIN project_aggregates pa
         ON pa.project_id   = $1::uuid
        AND pa.period_type  = 'daily'
        AND pa.period_start = ds.d
       ORDER BY ds.d ASC`,
      [projectId, dateFrom, dateTo],
    );
    return rows;
  }

  /**
   * Currently open PRs for the project, sorted by age descending.
   * author_membership_id returned raw — service applies consent redaction.
   *
   * EXPLAIN: Nested-loop through project_repos + Index Scan on
   * pull_requests(repository_id, state). < 3 ms.
   *
   * @example
   * const prs = await repo.selectOpenPrs(wsId, projId);
   */
  async selectOpenPrs(
    workspaceId: WorkspaceId,
    projectId:   string,
  ): Promise<OpenPrRow[]> {
    const { rows } = await this.db.query<OpenPrRow>(
      `WITH project_repo_ids AS (
         SELECT repository_id FROM project_repos WHERE project_id = $2::uuid
       )
       SELECT
         p.id,
         p.title,
         p.repository_id,
         p.author_membership_id,
         p.opened_at,
         EXTRACT(EPOCH FROM (now() - p.opened_at)) / 86400.0 AS age_days
       FROM pull_requests p
       JOIN project_repo_ids pri ON pri.repository_id = p.repository_id
       WHERE p.workspace_id = $1::uuid
         AND p.state        = 'open'
       ORDER BY age_days DESC
       LIMIT 100`,
      [workspaceId, projectId],
    );
    return rows;
  }

  /**
   * Total lines changed per contributor in the project over the range.
   * Returns all contributors; service applies consent map.
   *
   * @example
   * const rows = await repo.selectLinesByContributor(wsId, projId, '2026-06-01', '2026-06-18');
   */
  async selectLinesByContributor(
    workspaceId: WorkspaceId,
    projectId:   string,
    dateFrom:    string,
    dateTo:      string,
  ): Promise<LinesByContributorRow[]> {
    const { rows } = await this.db.query<LinesByContributorRow>(
      `WITH project_repo_ids AS (
         SELECT repository_id FROM project_repos WHERE project_id = $2::uuid
       )
       SELECT
         c.author_membership_id                          AS membership_id,
         SUM(c.lines_added + c.lines_removed)::bigint    AS total_lines_changed
       FROM commits c
       JOIN project_repo_ids pri ON pri.repository_id = c.repository_id
       WHERE c.workspace_id           = $1::uuid
         AND c.author_membership_id   IS NOT NULL
         AND c.committed_at::date     BETWEEN $3::date AND $4::date
       GROUP BY c.author_membership_id
       ORDER BY total_lines_changed DESC`,
      [workspaceId, projectId, dateFrom, dateTo],
    );
    return rows;
  }

  /**
   * Anonymous project-level CCS average (≥3 active days in range).
   *
   * @example
   * const ccs = await repo.selectCcsAggregate(wsId, projId, '2026-06-01', '2026-06-18');
   */
  async selectCcsAggregate(
    workspaceId: WorkspaceId,
    projectId:   string,
    dateFrom:    string,
    dateTo:      string,
  ): Promise<CcsAggregateRow> {
    const { rows } = await this.db.query<CcsAggregateRow>(
      `WITH project_contributors AS (
         SELECT DISTINCT c.author_membership_id AS membership_id
         FROM commits c
         JOIN project_repos pr ON pr.repository_id = c.repository_id
         WHERE pr.project_id            = $2::uuid
           AND c.workspace_id           = $1::uuid
           AND c.author_membership_id   IS NOT NULL
           AND c.committed_at::date     BETWEEN $3::date AND $4::date
       ),
       latest_score_per_dev AS (
         SELECT DISTINCT ON (ccs.membership_id)
           ccs.membership_id,
           ccs.score
         FROM commit_context_scores ccs
         JOIN project_contributors pc ON pc.membership_id = ccs.membership_id
         WHERE ccs.workspace_id          = $1::uuid
           AND ccs.date                  BETWEEN $3::date AND $4::date
           AND ccs.score                 IS NOT NULL
           AND ccs.active_days_in_window >= 3
         ORDER BY ccs.membership_id, ccs.date DESC
       )
       SELECT
         ROUND(AVG(score)::numeric, 2)::real AS project_ccs_average,
         COUNT(*)::int                        AS eligible_developer_count
       FROM latest_score_per_dev`,
      [workspaceId, projectId, dateFrom, dateTo],
    );
    return rows[0]!;
  }

  /**
   * Count of calendar days in range with zero commits.
   *
   * @example
   * const row = await repo.selectInactiveDays(projId, '2026-06-01', '2026-06-18');
   */
  async selectInactiveDays(
    projectId: string,
    dateFrom:  string,
    dateTo:    string,
  ): Promise<InactiveDaysRow> {
    const { rows } = await this.db.query<InactiveDaysRow>(
      `WITH date_series AS (
         SELECT generate_series($2::date, $3::date, '1 day'::interval)::date AS d
       )
       SELECT COUNT(*)::int AS inactive_days_count
       FROM date_series ds
       LEFT JOIN project_aggregates pa
         ON pa.project_id   = $1::uuid
        AND pa.period_type  = 'daily'
        AND pa.period_start = ds.d
       WHERE pa.total_commits IS NULL OR pa.total_commits = 0`,
      [projectId, dateFrom, dateTo],
    );
    return rows[0]!;
  }

  /**
   * Aggregated file heatmap JSONB across all daily rows in range.
   *
   * @example
   * const row = await repo.selectFileHeatmap(projId, '2026-06-01', '2026-06-18');
   */
  async selectFileHeatmap(
    projectId: string,
    dateFrom:  string,
    dateTo:    string,
  ): Promise<FileHeatmapRow> {
    const { rows } = await this.db.query<FileHeatmapRow>(
      `WITH daily_rows AS (
         SELECT file_heatmap
         FROM project_aggregates
         WHERE project_id   = $1::uuid
           AND period_type  = 'daily'
           AND period_start BETWEEN $2::date AND $3::date
           AND file_heatmap != '{}'::jsonb
       ),
       bucket_pairs AS (
         SELECT kv.key AS bucket, kv.value AS day_obj
         FROM daily_rows dr,
              jsonb_each(dr.file_heatmap) AS kv(key, value)
       )
       SELECT COALESCE(jsonb_object_agg(bucket, day_obj), '{}'::jsonb) AS file_heatmap
       FROM bucket_pairs`,
      [projectId, dateFrom, dateTo],
    );
    return rows[0] ?? { file_heatmap: {} };
  }

  /**
   * Rolled-up intent distribution JSONB from daily project_aggregates rows.
   *
   * @example
   * const row = await repo.selectIntentRollup(projId, '2026-06-01', '2026-06-18');
   */
  async selectIntentRollup(
    projectId: string,
    dateFrom:  string,
    dateTo:    string,
  ): Promise<IntentRollupRow> {
    const { rows } = await this.db.query<IntentRollupRow>(
      `WITH intent_pairs AS (
         SELECT kv.key, SUM(kv.value::bigint) AS total
         FROM project_aggregates pa,
              jsonb_each_text(COALESCE(pa.intent_distribution, '{}')) AS kv(key, value)
         WHERE pa.project_id   = $1::uuid
           AND pa.period_type  = 'daily'
           AND pa.period_start BETWEEN $2::date AND $3::date
         GROUP BY kv.key
       )
       SELECT COALESCE(jsonb_object_agg(key, total), '{}'::jsonb) AS intent_distribution
       FROM intent_pairs`,
      [projectId, dateFrom, dateTo],
    );
    return rows[0] ?? { intent_distribution: {} };
  }

  /**
   * All membership IDs of contributors to this project in the range.
   * Used by the service for batch consent checking.
   *
   * @example
   * const members = await repo.selectProjectMembers(wsId, projId, '2026-06-01', '2026-06-18');
   */
  async selectProjectMembers(
    workspaceId: WorkspaceId,
    projectId:   string,
    dateFrom:    string,
    dateTo:      string,
  ): Promise<ProjectMemberRow[]> {
    const { rows } = await this.db.query<ProjectMemberRow>(
      `SELECT DISTINCT c.author_membership_id AS membership_id
       FROM commits c
       JOIN project_repos pr ON pr.repository_id = c.repository_id
       WHERE pr.project_id           = $2::uuid
         AND c.workspace_id          = $1::uuid
         AND c.author_membership_id  IS NOT NULL
         AND c.committed_at::date    BETWEEN $3::date AND $4::date`,
      [workspaceId, projectId, dateFrom, dateTo],
    );
    return rows;
  }

  /**
   * Looks up full names for a set of membership IDs — used to annotate
   * consented contributors.  Only called after consent map confirms 'full'.
   *
   * @example
   * const names = await repo.selectMemberNames(['mid-1', 'mid-2']);
   */
  async selectMemberNames(
    membershipIds: MembershipId[],
  ): Promise<Array<{ membership_id: MembershipId; full_name: string }>> {
    if (membershipIds.length === 0) return [];
    const { rows } = await this.db.query<{ membership_id: MembershipId; full_name: string }>(
      `SELECT m.id AS membership_id, u.full_name
       FROM memberships m
       JOIN users u ON u.id = m.user_id
       WHERE m.id = ANY($1::uuid[])`,
      [membershipIds],
    );
    return rows;
  }
}
