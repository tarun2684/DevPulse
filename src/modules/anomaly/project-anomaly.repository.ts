/**
 * project-anomaly.repository.ts — Module 8.4 Project Anomalies.
 *
 * Three rule-based, project-level detection queries:
 *
 *   project_inactivity — per active project, has it had ANY commits on a
 *     given workspace-local calendar date? Read day-by-day by the service
 *     (mirroring 8.1's walk-back), joined through project_repos so a
 *     commit on any repository assigned to the project counts.
 *
 *   concentration_risk — per active project, the single developer's share
 *     of commits in a trailing 7-day window, only evaluated when the
 *     window has >= 5 total commits (PRD §8.4 threshold).
 *
 *   contributor_drop — per active project, active-contributor count this
 *     7-day window vs. the prior 7-day window.
 *
 * All three read from `commits` joined through `normalized_events
 * .occurred_local_date` (the same precomputed local-date bucketing used by
 * Module 3.2's dev_daily_aggregates recompute) and `project_repos` (a
 * repository can be shared by multiple projects — each project's
 * aggregate is computed independently, matching project_aggregates'
 * existing semantics, migration 0021).
 *
 * Computed for ALL projects regardless of any developer's consent state
 * (Rules §4.10.1 compute/read split) — concentration_risk's `detail`
 * includes the concentrated developer's raw membership_id; consent-aware
 * naming is applied entirely at the READ layer (reports.service.ts /
 * anomaly.controller.ts), never here.
 */

import type { DatabaseClient } from '../../shared/db/types.js';
import type { WorkspaceId, MembershipId } from '../../shared/types/branded.js';
import type { AnomalyType, AnomalySeverity, AnomalyRow } from './anomaly.repository.js';

export type ProjectId = string & { readonly __brand: 'ProjectId' };

export interface ActiveProjectRow {
  project_id: ProjectId;
  name:       string;
}

export class ProjectAnomalyRepository {
  constructor(private readonly db: DatabaseClient) {}

  /**
   * All currently-active projects in the workspace — the population every
   * project anomaly check iterates over.
   *
   * @example
   * const projects = await repo.listActiveProjects(wsId);
   */
  async listActiveProjects(workspaceId: WorkspaceId, client: DatabaseClient = this.db): Promise<ActiveProjectRow[]> {
    const { rows } = await client.query<ActiveProjectRow>(
      `SELECT id AS project_id, name
       FROM projects
       WHERE workspace_id = $1::uuid AND status = 'active'
       ORDER BY id ASC`,
      [workspaceId],
    );
    return rows;
  }

  /**
   * Whether the project had ANY commit (across all its assigned
   * repositories) on `isoDate` (workspace-local calendar date). Used by
   * the project_inactivity walk-back, mirroring 8.1's day-by-day check.
   *
   * @example
   * const active = await repo.hasCommitActivityOnDate(projectId, '2026-06-19');
   */
  async hasCommitActivityOnDate(
    projectId: ProjectId,
    isoDate: string,
    client: DatabaseClient = this.db,
  ): Promise<boolean> {
    const { rows } = await client.query<{ active: boolean }>(
      `SELECT EXISTS (
         SELECT 1
         FROM commits c
         JOIN normalized_events ne ON ne.id = c.normalized_event_id
         JOIN project_repos pr     ON pr.repository_id = c.repository_id
         WHERE pr.project_id          = $1::uuid
           AND ne.occurred_local_date = $2::date
       ) AS active`,
      [projectId, isoDate],
    );
    return rows[0]?.active ?? false;
  }

  /**
   * Per-developer commit counts for the project in
   * [windowStart, windowEnd] inclusive (workspace-local dates), plus the
   * window's total commit count — source data for concentration_risk
   * (PRD §8.4: "single developer contributing more than 80% of commits in
   * a 7-day window... at least 5 total commits"). Ordered by count
   * descending so the caller can read the top contributor directly.
   *
   * @example
   * const { rows, totalCommits } = await repo.findCommitsByDeveloper(projectId, '2026-06-13', '2026-06-19');
   */
  async findCommitsByDeveloper(
    projectId: ProjectId,
    windowStart: string,
    windowEnd: string,
    client: DatabaseClient = this.db,
  ): Promise<{ rows: Array<{ membership_id: MembershipId; commit_count: number }>; totalCommits: number }> {
    const { rows } = await client.query<{ membership_id: MembershipId | null; commit_count: string }>(
      `SELECT c.author_membership_id AS membership_id, COUNT(*)::text AS commit_count
       FROM commits c
       JOIN normalized_events ne ON ne.id = c.normalized_event_id
       JOIN project_repos pr     ON pr.repository_id = c.repository_id
       WHERE pr.project_id          = $1::uuid
         AND ne.occurred_local_date BETWEEN $2::date AND $3::date
       GROUP BY c.author_membership_id
       ORDER BY commit_count DESC`,
      [projectId, windowStart, windowEnd],
    );

    const developerRows = rows
      .filter((r): r is { membership_id: MembershipId; commit_count: string } => r.membership_id !== null)
      .map((r) => ({ membership_id: r.membership_id, commit_count: Number(r.commit_count) }));

    const totalCommits = developerRows.reduce((sum, r) => sum + r.commit_count, 0);

    return { rows: developerRows, totalCommits };
  }

  /**
   * Count of distinct developers (by membership) who committed to the
   * project in [windowStart, windowEnd] inclusive — source data for
   * contributor_drop (PRD §8.4: "active_contributors count... dropped 50%+
   * vs. the prior 7-day window").
   *
   * @example
   * const count = await repo.countActiveContributors(projectId, '2026-06-13', '2026-06-19');
   */
  async countActiveContributors(
    projectId: ProjectId,
    windowStart: string,
    windowEnd: string,
    client: DatabaseClient = this.db,
  ): Promise<number> {
    const { rows } = await client.query<{ active_contributors: string }>(
      `SELECT COUNT(DISTINCT c.author_membership_id)::text AS active_contributors
       FROM commits c
       JOIN normalized_events ne ON ne.id = c.normalized_event_id
       JOIN project_repos pr     ON pr.repository_id = c.repository_id
       WHERE pr.project_id          = $1::uuid
         AND ne.occurred_local_date BETWEEN $2::date AND $3::date
         AND c.author_membership_id IS NOT NULL`,
      [projectId, windowStart, windowEnd],
    );
    return Number(rows[0]?.active_contributors ?? 0);
  }

  /**
   * Idempotent upsert for project anomaly detections — INSERT ...
   * ON CONFLICT (workspace_id, type, subject_type, subject_id) DO UPDATE,
   * enabled by the partial unique index `anomalies_open_dedup_uidx`
   * (migration 0049, WHERE acknowledged = FALSE). A continuously-occurring
   * condition (project still inactive, concentration still high,
   * contributor count still dropped) refreshes the SAME open anomaly row's
   * `detail`/`detected_at` instead of inserting a new row every time the
   * daily job runs (Rules §5.2.5). If the existing row was already
   * acknowledged, the partial index does not match it, so this inserts a
   * fresh row instead — a re-occurring condition can always be re-flagged
   * after acknowledgment (PRD §8.5 acknowledgment-based deduplication).
   *
   * Does NOT invoke the §8.5 notification router directly — callers use
   * {@link ProjectAnomalyService}, which decides whether this was a fresh
   * insert (route) or a refresh (no re-route) by comparing detected_at
   * before/after.
   *
   * @example
   * const { row, wasInsert } = await repo.upsertAnomaly({
   *   workspaceId, type: 'project_inactivity', severity: 'warning',
   *   subjectId: projectId, detail: { consecutive_working_days: 3 },
   * });
   */
  async upsertAnomaly(
    input: {
      workspaceId: WorkspaceId;
      type: AnomalyType;
      severity: AnomalySeverity;
      subjectId: ProjectId;
      detail: Record<string, unknown>;
      detectedAt?: Date;
    },
    client: DatabaseClient = this.db,
  ): Promise<{ row: AnomalyRow; wasInsert: boolean }> {
    const { rows } = await client.query<AnomalyRow & { xmax_is_zero: boolean }>(
      `INSERT INTO anomalies (workspace_id, type, severity, subject_type, subject_id, detail, detected_at)
       VALUES ($1::uuid, $2::text, $3::text, 'project', $4::uuid, $5::jsonb, COALESCE($6::timestamptz, now()))
       ON CONFLICT (workspace_id, type, subject_type, subject_id) WHERE acknowledged = FALSE
       DO UPDATE SET detail = EXCLUDED.detail, detected_at = EXCLUDED.detected_at
       RETURNING id, workspace_id, type, severity, subject_type, subject_id::text AS subject_id,
                 detail, acknowledged, acknowledged_by_user_id::text AS acknowledged_by_user_id,
                 acknowledged_at, detected_at, created_at,
                 (xmax = 0) AS xmax_is_zero`,
      [
        input.workspaceId,
        input.type,
        input.severity,
        input.subjectId,
        JSON.stringify(input.detail),
        input.detectedAt ?? null,
      ],
    );
    const row = rows[0];
    if (!row) throw new Error('anomalies upsert returned no row — invariant violation');

    // Postgres convention for detecting INSERT vs. UPDATE within a single
    // ON CONFLICT statement: a freshly inserted row's system xmax is 0
    // (never been updated); an UPDATEd row has a non-zero xmax set by the
    // UPDATE itself. This is the standard, well-documented technique for
    // "was this an insert or an update" without a second round-trip.
    const { xmax_is_zero, ...anomalyRow } = row;
    return { row: anomalyRow, wasInsert: xmax_is_zero };
  }
}
