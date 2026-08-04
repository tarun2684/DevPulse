/**
 * project-aggregates.repository.ts — Module 3.4 Project Daily/Weekly Aggregates.
 *
 * Rolls up commit and PR activity across ALL repositories currently
 * assigned to a project (many-to-many via project_repos — Rules §5.2.7
 * CTE join, not N+1). A repository shared by multiple projects contributes
 * to each project's aggregate independently: the join is scoped by
 * `project_id` so the same commit is counted once per project that owns
 * its repository (PRD §3.4 explicit requirement).
 *
 * This is PROJECT-level data — Rules §4.2 (Consent Guard) does NOT apply.
 * `concentration_index` is a percentage (no name); `active_contributors`
 * is a count. Visibility is RBAC-only (workspace membership), matching
 * PRD §7.4 Project KPIs which are broadly visible to all roles.
 *
 * Idempotent on (project_id, period_type, period_start) via UPSERT
 * (Rules §5.2.5) — the metrics.recompute_project_aggregate worker may
 * replay safely.
 */

import type { DatabaseClient } from '../../shared/db/types.js';
import type { MembershipId, WorkspaceId } from '../../shared/types/branded.js';
import type { ProjectId } from '../projects/projects.repository.js';

export type ProjectAggregatePeriodType = 'daily' | 'weekly';

export interface ProjectAggregateRow {
  project_id:                ProjectId;
  workspace_id:              WorkspaceId;
  period_type:               ProjectAggregatePeriodType;
  period_start:              string; // 'YYYY-MM-DD'
  period_end:                string; // 'YYYY-MM-DD'
  total_commits:             number;
  total_lines_changed:       number;
  active_contributors:       number;
  prs_opened:                number;
  prs_merged:                number;
  prs_closed:                number;
  avg_pr_cycle_time_seconds: number | null;
  oldest_open_pr_age_days:   number | null;
  intent_distribution:       Record<string, number>;
  concentration_index:       number | null;
  /** Per-file-path-bucket, per-day line-change counts. Populated for period_type='daily' only. */
  file_heatmap:              Record<string, Record<string, number>>;
  computed_at:               Date;
  created_at:                Date;
  updated_at:                Date;
}

export interface RecomputeProjectAggregateInput {
  workspaceId: WorkspaceId;
  projectId:   ProjectId;
  periodType:  ProjectAggregatePeriodType;
  /** Inclusive period start, workspace-local: a calendar date for 'daily', a Monday for 'weekly'. */
  periodStart: string;
  /** Inclusive period end, workspace-local: equals periodStart for 'daily', periodStart + 6 for 'weekly'. */
  periodEnd:   string;
  /** IANA timezone — bucket commit/PR timestamps onto the same local-day grid as the rest of Module 3. */
  timezone:    string;
}

export class ProjectAggregatesRepository {
  constructor(private readonly db: DatabaseClient) {}

  /**
   * Recomputes one (project, period_type, period_start) aggregate from
   * source tables (joined through project_repos for the many-to-many) and
   * UPSERTs the result.
   *
   * @example
   * const row = await repo.recompute({
   *   workspaceId: wsId, projectId: projId, periodType: 'daily',
   *   periodStart: '2026-06-03', periodEnd: '2026-06-03', timezone: 'America/New_York',
   * }, tx);
   */
  async recompute(
    input:  RecomputeProjectAggregateInput,
    client: DatabaseClient = this.db,
  ): Promise<ProjectAggregateRow> {
    const { rows } = await client.query<ProjectAggregateRow & { intent_distribution: unknown }>(
      `WITH project_repo_ids AS (
         SELECT repository_id FROM project_repos WHERE project_id = $2::uuid
       ),
       -- All commits in the period, in any repo this project owns. Bucketed
       -- by the row's own local date via the workspace timezone (consistent
       -- with occurred_local_date precomputation elsewhere in Module 3).
       period_commits AS (
         SELECT c.*
         FROM commits c
         JOIN project_repo_ids pr ON pr.repository_id = c.repository_id
         WHERE c.workspace_id = $1::uuid
           AND (c.committed_at AT TIME ZONE $6::text)::date BETWEEN $3::date AND $4::date
       ),
       commit_totals AS (
         SELECT
           COUNT(*)::int                                        AS total_commits,
           COALESCE(SUM(lines_added + lines_removed), 0)::int   AS total_lines_changed,
           COUNT(DISTINCT author_membership_id)::smallint       AS active_contributors
         FROM period_commits
       ),
       -- Per-author commit counts — feeds concentration_index (top contributor %).
       author_counts AS (
         SELECT author_membership_id, COUNT(*)::int AS n
         FROM period_commits
         WHERE author_membership_id IS NOT NULL
         GROUP BY author_membership_id
       ),
       top_author AS (
         SELECT COALESCE(MAX(n), 0) AS top_count FROM author_counts
       ),
       intent_pairs AS (
         SELECT COALESCE(intent_tag, 'unclassified') AS key, COUNT(*)::int AS n
         FROM period_commits
         GROUP BY COALESCE(intent_tag, 'unclassified')
       ),
       intent_json AS (
         SELECT COALESCE(jsonb_object_agg(key, n), '{}'::jsonb) AS distribution
         FROM intent_pairs
       ),
       -- PR lifecycle counts — each bucketed by its own lifecycle timestamp
       -- falling within the period (a PR can be counted in prs_opened for
       -- one period and prs_merged for a later one).
       pr_opened_stats AS (
         SELECT COUNT(*)::int AS n
         FROM pull_requests p
         JOIN project_repo_ids pr ON pr.repository_id = p.repository_id
         WHERE p.workspace_id = $1::uuid
           AND (p.opened_at AT TIME ZONE $6::text)::date BETWEEN $3::date AND $4::date
       ),
       pr_merged_stats AS (
         SELECT COUNT(*)::int AS n,
                AVG(p.cycle_time_seconds)::int AS avg_cycle_seconds
         FROM pull_requests p
         JOIN project_repo_ids pr ON pr.repository_id = p.repository_id
         WHERE p.workspace_id = $1::uuid
           AND p.merged_at IS NOT NULL
           AND (p.merged_at AT TIME ZONE $6::text)::date BETWEEN $3::date AND $4::date
       ),
       pr_closed_stats AS (
         SELECT COUNT(*)::int AS n
         FROM pull_requests p
         JOIN project_repo_ids pr ON pr.repository_id = p.repository_id
         WHERE p.workspace_id = $1::uuid
           AND p.state = 'closed'
           AND p.closed_at IS NOT NULL
           AND (p.closed_at AT TIME ZONE $6::text)::date BETWEEN $3::date AND $4::date
       ),
       -- Live snapshot (NOT period-bound): age of the single oldest PR that
       -- is open *right now*, regardless of which period we're computing —
       -- matches the spec's literal "now() minus opened_at".
       oldest_open_pr AS (
         SELECT EXTRACT(EPOCH FROM (now() - MIN(p.opened_at))) / 86400.0 AS age_days
         FROM pull_requests p
         JOIN project_repo_ids pr ON pr.repository_id = p.repository_id
         WHERE p.workspace_id = $1::uuid
           AND p.state = 'open'
       ),
       -- File heatmap (daily period_type only): per-bucket (dir depth ≤ 3), per-day
       -- lines changed.  Buckets are derived from commit file_paths array column.
       -- For 'weekly' periods this CTE produces an empty object (see INSERT SELECT).
       file_path_activity AS (
         SELECT
           -- Truncate path to at most 3 directory components for bucketing.
           -- e.g. "src/modules/auth/session.ts" → "src/modules/auth"
           CASE
             WHEN $5::text = 'daily' THEN
               regexp_replace(fp.path, '^((?:[^/]+/){0,2}[^/]+).*$', '\\1')
             ELSE NULL
           END AS bucket,
           (c.committed_at AT TIME ZONE $6::text)::date::text AS day,
           SUM(c.lines_added + c.lines_removed)::int           AS lines
         FROM commits c,
              unnest(c.file_paths) AS fp(path)
         JOIN project_repo_ids pri ON pri.repository_id = c.repository_id
         WHERE c.workspace_id = $1::uuid
           AND $5::text = 'daily'
           AND (c.committed_at AT TIME ZONE $6::text)::date BETWEEN $3::date AND $4::date
           AND fp.path IS NOT NULL
         GROUP BY bucket, day
       ),
       file_heatmap_json AS (
         SELECT
           CASE WHEN $5::text = 'daily' THEN
             COALESCE(
               (SELECT jsonb_object_agg(bucket, jsonb_build_object(day, lines))
                FROM file_path_activity
                WHERE bucket IS NOT NULL),
               '{}'::jsonb
             )
           ELSE '{}'::jsonb
           END AS heatmap
       )
       INSERT INTO project_aggregates (
         project_id, workspace_id, period_type, period_start, period_end,
         total_commits, total_lines_changed, active_contributors,
         prs_opened, prs_merged, prs_closed,
         avg_pr_cycle_time_seconds, oldest_open_pr_age_days,
         intent_distribution, concentration_index,
         file_heatmap,
         computed_at, updated_at
       )
       SELECT
         $2::uuid, $1::uuid, $5::text, $3::date, $4::date,
         ct.total_commits, ct.total_lines_changed, ct.active_contributors,
         pos.n, pms.n, pcs.n,
         pms.avg_cycle_seconds, oop.age_days,
         ij.distribution,
         CASE
           WHEN ct.total_commits = 0 THEN NULL
           ELSE (ta.top_count::real / ct.total_commits::real) * 100
         END,
         fhj.heatmap,
         now(), now()
       FROM commit_totals ct, top_author ta, intent_json ij,
            pr_opened_stats pos, pr_merged_stats pms, pr_closed_stats pcs,
            oldest_open_pr oop, file_heatmap_json fhj
       ON CONFLICT (project_id, period_type, period_start) DO UPDATE SET
         period_end                = EXCLUDED.period_end,
         total_commits             = EXCLUDED.total_commits,
         total_lines_changed       = EXCLUDED.total_lines_changed,
         active_contributors       = EXCLUDED.active_contributors,
         prs_opened                = EXCLUDED.prs_opened,
         prs_merged                = EXCLUDED.prs_merged,
         prs_closed                = EXCLUDED.prs_closed,
         avg_pr_cycle_time_seconds = EXCLUDED.avg_pr_cycle_time_seconds,
         oldest_open_pr_age_days   = EXCLUDED.oldest_open_pr_age_days,
         intent_distribution       = EXCLUDED.intent_distribution,
         concentration_index       = EXCLUDED.concentration_index,
         file_heatmap              = EXCLUDED.file_heatmap,
         computed_at               = now(),
         updated_at                = now()
       RETURNING project_id, workspace_id, period_type, period_start::text, period_end::text,
                 total_commits, total_lines_changed, active_contributors,
                 prs_opened, prs_merged, prs_closed,
                 avg_pr_cycle_time_seconds, oldest_open_pr_age_days,
                 intent_distribution, concentration_index,
                 file_heatmap,
                 computed_at, created_at, updated_at`,
      [
        input.workspaceId,
        input.projectId,
        input.periodStart,
        input.periodEnd,
        input.periodType,
        input.timezone,
      ],
    );

    const row = rows[0];
    if (!row) {
      throw new Error('project_aggregates upsert returned no row — invariant violation');
    }
    return {
      ...row,
      intent_distribution: row.intent_distribution as Record<string, number>,
      file_heatmap:        (row.file_heatmap ?? {}) as Record<string, Record<string, number>>,
    };
  }

  /**
   * @example
   * const row = await repo.findByProjectAndPeriod(wsId, projId, 'daily', '2026-06-03');
   */
  async findByProjectAndPeriod(
    workspaceId:  WorkspaceId,
    projectId:    ProjectId,
    periodType:   ProjectAggregatePeriodType,
    periodStart:  string,
    client: DatabaseClient = this.db,
  ): Promise<ProjectAggregateRow | null> {
    const { rows } = await client.query<ProjectAggregateRow & { intent_distribution: unknown }>(
      `SELECT project_id, workspace_id, period_type, period_start::text, period_end::text,
              total_commits, total_lines_changed, active_contributors,
              prs_opened, prs_merged, prs_closed,
              avg_pr_cycle_time_seconds, oldest_open_pr_age_days,
              intent_distribution, concentration_index,
              file_heatmap,
              computed_at, created_at, updated_at
       FROM project_aggregates
       WHERE workspace_id = $1::uuid AND project_id = $2::uuid
         AND period_type = $3::text AND period_start = $4::date`,
      [workspaceId, projectId, periodType, periodStart],
    );
    const row = rows[0];
    if (!row) return null;
    return {
      ...row,
      intent_distribution: row.intent_distribution as Record<string, number>,
      file_heatmap:        (row.file_heatmap ?? {}) as Record<string, Record<string, number>>,
    };
  }

  /**
   * Lists a project's aggregate history for one period_type, newest first,
   * cursor-paginated on `period_start`.
   *
   * @example
   * const rows = await repo.listForProject(wsId, projId, {
   *   periodType: 'weekly', fromPeriodStart: '2026-05-04', toPeriodStart: '2026-06-01', pageSize: 8,
   * });
   */
  async listForProject(
    workspaceId: WorkspaceId,
    projectId:   ProjectId,
    filters: {
      periodType:        ProjectAggregatePeriodType;
      fromPeriodStart?:  string;
      toPeriodStart?:    string;
      cursorPeriodStart?: string;
      pageSize:          number;
    },
    client: DatabaseClient = this.db,
  ): Promise<ProjectAggregateRow[]> {
    const { rows } = await client.query<ProjectAggregateRow & { intent_distribution: unknown }>(
      `SELECT project_id, workspace_id, period_type, period_start::text, period_end::text,
              total_commits, total_lines_changed, active_contributors,
              prs_opened, prs_merged, prs_closed,
              avg_pr_cycle_time_seconds, oldest_open_pr_age_days,
              intent_distribution, concentration_index,
              file_heatmap,
              computed_at, created_at, updated_at
       FROM project_aggregates
       WHERE workspace_id               = $1::uuid
         AND project_id                 = $2::uuid
         AND period_type                = $3::text
         AND ($4::date IS NULL          OR period_start >= $4::date)
         AND ($5::date IS NULL          OR period_start <= $5::date)
         AND ($6::date IS NULL          OR period_start <  $6::date)
       ORDER BY period_start DESC
       LIMIT LEAST($7::integer, 100)`,
      [
        workspaceId, projectId, filters.periodType,
        filters.fromPeriodStart   ?? null,
        filters.toPeriodStart     ?? null,
        filters.cursorPeriodStart ?? null,
        filters.pageSize,
      ],
    );
    return rows.map(row => ({
      ...row,
      intent_distribution: row.intent_distribution as Record<string, number>,
      file_heatmap:        (row.file_heatmap ?? {}) as Record<string, Record<string, number>>,
    }));
  }

  /**
   * Finds the single top commit author for a project over a date range
   * (PRD §4.4 concentration_risk attribution).
   *
   * The caller is responsible for consent-checking the returned
   * `membershipId` before surfacing `fullName` in any generated text — this
   * method itself performs no redaction, and its result MUST NOT be
   * persisted to `insights.source_data_ref` or any other stored field.
   *
   * @example
   * const top = await repo.findTopContributor(wsId, projId, '2026-06-01', '2026-06-07', 'America/New_York');
   * // => { membershipId: '8f3e2a10-...', fullName: 'Priya Shah', commitCount: 14 }
   */
  async findTopContributor(
    workspaceId: WorkspaceId,
    projectId:   ProjectId,
    periodStart: string,
    periodEnd:   string,
    timezone:    string,
    client: DatabaseClient = this.db,
  ): Promise<{ membershipId: MembershipId; fullName: string; commitCount: number } | null> {
    const { rows } = await client.query<{ membership_id: MembershipId; full_name: string; commit_count: number }>(
      `WITH project_repo_ids AS (
         SELECT repository_id FROM project_repos WHERE project_id = $2::uuid
       ),
       period_commits AS (
         SELECT c.author_membership_id
         FROM commits c
         JOIN project_repo_ids pr ON pr.repository_id = c.repository_id
         WHERE c.workspace_id = $1::uuid
           AND c.author_membership_id IS NOT NULL
           AND (c.committed_at AT TIME ZONE $5::text)::date BETWEEN $3::date AND $4::date
       ),
       author_counts AS (
         SELECT author_membership_id, COUNT(*)::int AS commit_count
         FROM period_commits
         GROUP BY author_membership_id
       )
       SELECT ac.author_membership_id AS membership_id, u.full_name, ac.commit_count
       FROM author_counts ac
       JOIN memberships m ON m.id = ac.author_membership_id
       JOIN users u ON u.id = m.user_id
       ORDER BY ac.commit_count DESC
       LIMIT 1`,
      [workspaceId, projectId, periodStart, periodEnd, timezone],
    );
    const row = rows[0];
    if (!row) return null;
    return { membershipId: row.membership_id, fullName: row.full_name, commitCount: row.commit_count };
  }
}
