/**
 * forecasts.repository.ts — Module 4.6 Forecasting (PRD §4.6, migration 0030).
 *
 * `forecasts` is a CURRENT-VALUE table: UPSERT on
 * (workspace_id, kind, subject_type, subject_id) — weekly recompute
 * overwrites the prior forecast for the same subject (task spec).
 *
 * `forecast_generation_runs` mirrors `insight_generation_runs` (migration
 * 0025) for idempotent per-(workspace, week_start) run tracking
 * (Rules §5.2.5, §12.8).
 *
 * Data-source queries (weekly velocity / PR flow / developer commit trend)
 * read from the already-recomputed `project_aggregates` /
 * `dev_daily_aggregates` tables (Module 3) — no new aggregation logic.
 */

import type { DatabaseClient } from '../../shared/db/types.js';
import type { WorkspaceId, MembershipId } from '../../shared/types/branded.js';
import type { ProjectId } from '../projects/projects.repository.js';
import type { ForecastKind, Forecast, ConfidenceLevel } from './llm-provider.interface.js';

export interface ForecastRow {
  id:           string;
  workspace_id: WorkspaceId;
  kind:         ForecastKind;
  subject_type: 'project' | 'developer' | 'team';
  subject_id:   string;
  result:       Forecast;
  confidence:   ConfidenceLevel;
  computed_at:  Date;
  created_at:   Date;
  updated_at:   Date;
}

export type ForecastGenerationRunStatus = 'pending' | 'running' | 'complete' | 'skipped';

export interface ForecastGenerationRunRow {
  workspace_id:        WorkspaceId;
  week_start:          string;
  status:              ForecastGenerationRunStatus;
  skip_reason:         string | null;
  forecasts_generated: number;
  started_at:          Date | null;
  completed_at:        Date | null;
  created_at:          Date;
  updated_at:          Date;
}

export interface ListForecastsFilters {
  kind?:        ForecastKind;
  subjectType?: 'project' | 'developer' | 'team';
  subjectId?:   string;
}

export interface UpsertForecastInput {
  workspaceId: WorkspaceId;
  kind:        ForecastKind;
  subjectType: 'project' | 'developer' | 'team';
  subjectId:   string;
  result:      Forecast;
  confidence:  ConfidenceLevel;
}

export class ForecastsRepository {
  constructor(private readonly db: DatabaseClient) {}

  // ---------------------------------------------------------------------------
  // forecasts
  // ---------------------------------------------------------------------------

  /**
   * UPSERTs the current forecast for one (kind, subject_type, subject_id) —
   * overwrites the prior value for the same subject (task spec).
   *
   * @example
   * const row = await repo.upsertForecast({
   *   workspaceId: wsId, kind: 'pace', subjectType: 'project', subjectId: projId,
   *   result: { kind: 'pace', subjectType: 'project', subjectId: projId, paceAssessment: 'declining', summary: '...', confidence: 'medium' },
   *   confidence: 'medium',
   * });
   */
  async upsertForecast(input: UpsertForecastInput, client: DatabaseClient = this.db): Promise<ForecastRow> {
    const { rows } = await client.query<ForecastRow & { result: unknown }>(
      `INSERT INTO forecasts (workspace_id, kind, subject_type, subject_id, result, confidence, computed_at, updated_at)
       VALUES ($1::uuid, $2::text, $3::text, $4::uuid, $5::jsonb, $6::text, now(), now())
       ON CONFLICT (workspace_id, kind, subject_type, subject_id) DO UPDATE SET
         result      = EXCLUDED.result,
         confidence  = EXCLUDED.confidence,
         computed_at = now(),
         updated_at  = now()
       RETURNING id, workspace_id, kind, subject_type, subject_id, result, confidence,
                 computed_at, created_at, updated_at`,
      [
        input.workspaceId,
        input.kind,
        input.subjectType,
        input.subjectId,
        JSON.stringify(input.result),
        input.confidence,
      ],
    );
    const row = rows[0];
    if (!row) throw new Error('forecasts upsert returned no row — invariant violation');
    return { ...row, result: row.result as Forecast };
  }

  /**
   * @example
   * const { items } = await repo.listForWorkspace(wsId, { kind: 'pace' });
   */
  async listForWorkspace(
    workspaceId: WorkspaceId,
    filters: ListForecastsFilters,
    client: DatabaseClient = this.db,
  ): Promise<ForecastRow[]> {
    const { rows } = await client.query<ForecastRow & { result: unknown }>(
      `SELECT id, workspace_id, kind, subject_type, subject_id, result, confidence,
              computed_at, created_at, updated_at
       FROM forecasts
       WHERE workspace_id              = $1::uuid
         AND ($2::text IS NULL         OR kind = $2::text)
         AND ($3::text IS NULL         OR subject_type = $3::text)
         AND ($4::uuid IS NULL         OR subject_id = $4::uuid)
       ORDER BY kind ASC, subject_type ASC, subject_id ASC`,
      [workspaceId, filters.kind ?? null, filters.subjectType ?? null, filters.subjectId ?? null],
    );
    return rows.map((row) => ({ ...row, result: row.result as Forecast }));
  }

  // ---------------------------------------------------------------------------
  // forecast_generation_runs (idempotency, mirrors insight_generation_runs)
  // ---------------------------------------------------------------------------

  /**
   * @example
   * await repo.startRun(wsId, '2026-06-08');
   */
  async startRun(workspaceId: WorkspaceId, weekStart: string, client: DatabaseClient = this.db): Promise<ForecastGenerationRunRow> {
    const { rows } = await client.query<ForecastGenerationRunRow>(
      `INSERT INTO forecast_generation_runs (workspace_id, week_start, status, started_at, updated_at)
       VALUES ($1::uuid, $2::date, 'running', now(), now())
       ON CONFLICT (workspace_id, week_start) DO UPDATE SET
         status     = 'running',
         started_at = now(),
         updated_at = now()
       RETURNING workspace_id, week_start::text, status, skip_reason, forecasts_generated,
                 started_at, completed_at, created_at, updated_at`,
      [workspaceId, weekStart],
    );
    const row = rows[0];
    if (!row) throw new Error('forecast_generation_runs startRun returned no row');
    return row;
  }

  /**
   * @example
   * await repo.completeRun(wsId, '2026-06-08', 5);
   */
  async completeRun(
    workspaceId: WorkspaceId,
    weekStart: string,
    forecastsGenerated: number,
    client: DatabaseClient = this.db,
  ): Promise<ForecastGenerationRunRow> {
    const { rows } = await client.query<ForecastGenerationRunRow>(
      `UPDATE forecast_generation_runs
       SET status = 'complete', forecasts_generated = $3::smallint, completed_at = now(), updated_at = now()
       WHERE workspace_id = $1::uuid AND week_start = $2::date
       RETURNING workspace_id, week_start::text, status, skip_reason, forecasts_generated,
                 started_at, completed_at, created_at, updated_at`,
      [workspaceId, weekStart, forecastsGenerated],
    );
    const row = rows[0];
    if (!row) throw new Error('forecast_generation_runs completeRun returned no row');
    return row;
  }

  /**
   * @example
   * await repo.skipRun(wsId, '2026-06-08', 'plan_not_eligible');
   */
  async skipRun(
    workspaceId: WorkspaceId,
    weekStart: string,
    skipReason: string,
    client: DatabaseClient = this.db,
  ): Promise<ForecastGenerationRunRow> {
    const { rows } = await client.query<ForecastGenerationRunRow>(
      `INSERT INTO forecast_generation_runs (workspace_id, week_start, status, skip_reason, started_at, completed_at, updated_at)
       VALUES ($1::uuid, $2::date, 'skipped', $3::text, now(), now(), now())
       ON CONFLICT (workspace_id, week_start) DO UPDATE SET
         status       = 'skipped',
         skip_reason  = EXCLUDED.skip_reason,
         started_at   = COALESCE(forecast_generation_runs.started_at, now()),
         completed_at = now(),
         updated_at   = now()
       RETURNING workspace_id, week_start::text, status, skip_reason, forecasts_generated,
                 started_at, completed_at, created_at, updated_at`,
      [workspaceId, weekStart, skipReason],
    );
    const row = rows[0];
    if (!row) throw new Error('forecast_generation_runs skipRun returned no row');
    return row;
  }

  // ---------------------------------------------------------------------------
  // Data sources for forecast inputs
  // ---------------------------------------------------------------------------

  /**
   * Trailing weekly commit velocity for a project, oldest first, from
   * `project_aggregates` (period_type='weekly').
   *
   * @example
   * const weeks = await repo.getProjectWeeklyVelocity(wsId, projId, 8);
   */
  async getProjectWeeklyVelocity(
    workspaceId: WorkspaceId,
    projectId: ProjectId,
    weeks: number,
    client: DatabaseClient = this.db,
  ): Promise<Array<{ weekStart: string; commits: number }>> {
    const { rows } = await client.query<{ week_start: string; total_commits: number }>(
      `SELECT period_start::text AS week_start, total_commits
       FROM project_aggregates
       WHERE workspace_id = $1::uuid AND project_id = $2::uuid AND period_type = 'weekly'
       ORDER BY period_start DESC
       LIMIT $3::integer`,
      [workspaceId, projectId, weeks],
    );
    return rows.reverse().map((r) => ({ weekStart: r.week_start, commits: Number(r.total_commits) }));
  }

  /**
   * Trailing weekly PR open/merge flow for a project, oldest first, from
   * `project_aggregates` (period_type='weekly').
   *
   * @example
   * const weeks = await repo.getProjectWeeklyPrFlow(wsId, projId, 8);
   */
  async getProjectWeeklyPrFlow(
    workspaceId: WorkspaceId,
    projectId: ProjectId,
    weeks: number,
    client: DatabaseClient = this.db,
  ): Promise<Array<{ weekStart: string; opened: number; merged: number }>> {
    const { rows } = await client.query<{ week_start: string; prs_opened: number; prs_merged: number }>(
      `SELECT period_start::text AS week_start, prs_opened, prs_merged
       FROM project_aggregates
       WHERE workspace_id = $1::uuid AND project_id = $2::uuid AND period_type = 'weekly'
       ORDER BY period_start DESC
       LIMIT $3::integer`,
      [workspaceId, projectId, weeks],
    );
    return rows.reverse().map((r) => ({ weekStart: r.week_start, opened: Number(r.prs_opened), merged: Number(r.prs_merged) }));
  }

  /**
   * Trailing weekly commit counts for one developer, oldest first, rolled up
   * from `dev_daily_aggregates` by ISO week (Monday start).
   *
   * @example
   * const weeks = await repo.getDeveloperWeeklyCommits(wsId, memId, 4);
   */
  async getDeveloperWeeklyCommits(
    workspaceId: WorkspaceId,
    membershipId: MembershipId,
    weeks: number,
    client: DatabaseClient = this.db,
  ): Promise<Array<{ weekStart: string; commits: number }>> {
    const { rows } = await client.query<{ week_start: string; commits: number }>(
      `SELECT date_trunc('week', date)::date::text AS week_start,
              SUM(total_commits)::int AS commits
       FROM dev_daily_aggregates
       WHERE workspace_id = $1::uuid AND membership_id = $2::uuid
       GROUP BY date_trunc('week', date)
       ORDER BY date_trunc('week', date) DESC
       LIMIT $3::integer`,
      [workspaceId, membershipId, weeks],
    );
    return rows.reverse().map((r) => ({ weekStart: r.week_start, commits: Number(r.commits) }));
  }
}
