/**
 * insights.repository.ts — Module 4.2 Daily Insight Generation.
 *
 * Persists AI-generated insights (developer/project/team level) and tracks
 * per-(workspace, date) generation run status.
 *
 * Computed for ALL eligible subjects regardless of consent (compute/read
 * split, Rules §4.10.1). `is_aggregate_only` marks rows for non-consented
 * developers — the read layer (insights.service.ts list methods) MUST fold
 * these into an anonymous team-level signal, never expose subject_id or any
 * derived name (PRD §4.3, Rules §4.2/§4.3).
 *
 * manager_feedback writes go through audit_log in the SAME transaction
 * (Rules §4.7.1) — see recordFeedback().
 */

import type { DatabaseClient, DatabaseTransaction } from '../../shared/db/types.js';
import type { WorkspaceId, MembershipId, UserId } from '../../shared/types/branded.js';
import type { ProjectId } from '../projects/projects.repository.js';
import type { AuditRepository } from '../audit/audit.repository.js';
import type {
  InsightType,
  InsightSeverity,
  ConfidenceLevel,
  SourceDataRef,
} from './llm-provider.interface.js';

export type InsightSubjectType = 'developer' | 'project' | 'team';
export type InsightRunStatus   = 'pending' | 'running' | 'complete' | 'skipped';
export type ManagerFeedback    = 'accurate' | 'inaccurate';

export interface InsightShareRow {
  id:                        string;
  workspace_id:              WorkspaceId;
  insight_id:                string;
  shared_by_user_id:         string;
  shared_with_membership_id: MembershipId;
  original_body:             string;
  edited_body:               string;
  created_at:                Date;
}

export interface PromptVersionAccuracyRow {
  prompt_key:        string;
  prompt_version:    number;
  total_insights:    number;
  feedback_count:    number;
  accurate_count:    number;
  inaccurate_count:  number;
  accuracy_rate:     number | null;
}

export interface InsightRow {
  id:                string;
  workspace_id:      WorkspaceId;
  subject_type:      InsightSubjectType;
  subject_id:        string;
  period_date:       string; // 'YYYY-MM-DD'
  type:              InsightType;
  severity:          InsightSeverity;
  body:              string;
  confidence:        ConfidenceLevel;
  source_data_ref:   SourceDataRef;
  prompt_key:        string;
  prompt_version:    number;
  is_aggregate_only: boolean;
  manager_feedback:  ManagerFeedback | null;
  feedback_at:       Date | null;
  created_at:        Date;
}

export interface InsertInsightInput {
  workspaceId:     WorkspaceId;
  subjectType:     InsightSubjectType;
  /** MembershipId for 'developer', ProjectId for 'project', WorkspaceId for 'team'. */
  subjectId:       string;
  periodDate:      string; // 'YYYY-MM-DD'
  type:            InsightType;
  severity:        InsightSeverity;
  body:            string;
  confidence:      ConfidenceLevel;
  sourceDataRef:   SourceDataRef;
  promptKey:       string;
  promptVersion:   number;
  isAggregateOnly: boolean;
}

export interface ListInsightsFilters {
  subjectType?: InsightSubjectType;
  subjectId?:   string;
  type?:        InsightType;
  severity?:    InsightSeverity;
  fromDate?:    string;
  toDate?:      string;
  cursorId?:    string;
  pageSize:     number;
}

/**
 * Filters for the Insight History endpoint (PRD §4.9). Same shape as
 * {@link ListInsightsFilters} except the cursor encodes (created_at, id) —
 * this list is ordered by created_at DESC, not period_date/id — and
 * `callerMembershipId` drives the self-view consent exception.
 */
export interface ListInsightHistoryFilters {
  subjectType?:        InsightSubjectType;
  subjectId?:          string;
  type?:               InsightType;
  severity?:           InsightSeverity;
  fromDate?:           string;
  toDate?:             string;
  cursorCreatedAt?:    string; // ISO timestamp, exclusive
  cursorId?:           string; // tiebreaker for cursorCreatedAt
  pageSize:            number;
  /** Caller's own membership ID — developer-subject rows with this ID are never filtered (self-view exception). */
  callerMembershipId?: MembershipId;
}

/** Weekly counts by insight type, plus the date range they cover. */
export interface WeeklyInsightCounts {
  from:   string; // 'YYYY-MM-DD'
  to:     string; // 'YYYY-MM-DD'
  counts: Record<InsightType, number>;
}

export interface InsightGenerationRunRow {
  workspace_id:       WorkspaceId;
  period_date:        string;
  status:             InsightRunStatus;
  skip_reason:        string | null;
  insights_generated: number;
  started_at:         Date | null;
  completed_at:       Date | null;
}

/** One eligible developer for insight generation — active days computed over the trailing window. */
export interface EligibleDeveloperRow {
  membership_id: MembershipId;
  full_name:     string;
  active_days:   number;
}

/** One active project for insight generation. */
export interface ActiveProjectRow {
  project_id: ProjectId;
  name:       string;
}

export class InsightsRepository {
  constructor(private readonly db: DatabaseClient) {}

  /**
   * @example
   * await repo.insertInsight({
   *   workspaceId, subjectType: 'developer', subjectId: membershipId,
   *   periodDate: '2026-06-12', type: 'recognition', severity: 'info',
   *   body: 'You kept a steady commit rhythm this week...',
   *   confidence: 'high',
   *   sourceDataRef: { metricKey: 'dev_daily_aggregates', periodStart: '2026-05-29', periodEnd: '2026-06-12', value: { ... } },
   *   promptKey: 'developer_insight', promptVersion: 1, isAggregateOnly: false,
   * }, tx);
   */
  async insertInsight(input: InsertInsightInput, client: DatabaseClient = this.db): Promise<InsightRow> {
    const { rows } = await client.query<InsightRow>(
      `INSERT INTO insights (
         workspace_id, subject_type, subject_id, period_date,
         type, severity, body, confidence, source_data_ref,
         prompt_key, prompt_version, is_aggregate_only
       ) VALUES ($1::uuid, $2::text, $3::uuid, $4::date, $5::text, $6::text, $7::text, $8::text, $9::jsonb, $10::text, $11::int, $12::boolean)
       RETURNING id, workspace_id, subject_type, subject_id::text AS subject_id,
                 period_date::text, type, severity, body, confidence,
                 source_data_ref, prompt_key, prompt_version, is_aggregate_only,
                 manager_feedback, feedback_at, created_at`,
      [
        input.workspaceId,
        input.subjectType,
        input.subjectId,
        input.periodDate,
        input.type,
        input.severity,
        input.body,
        input.confidence,
        JSON.stringify(input.sourceDataRef),
        input.promptKey,
        input.promptVersion,
        input.isAggregateOnly,
      ],
    );
    const row = rows[0];
    if (!row) throw new Error('insights insert returned no row — invariant violation');
    return row;
  }

  /**
   * Lists insights for a workspace, newest first, cursor-paginated on `id`.
   * Caller (service) applies consent projection for subject_type='developer'
   * rows — this method returns raw rows including is_aggregate_only.
   *
   * @example
   * const rows = await repo.listForWorkspace(wsId, {
   *   type: 'flag', severity: 'warning', fromDate: '2026-06-01', toDate: '2026-06-12', pageSize: 50,
   * });
   */
  async listForWorkspace(
    workspaceId: WorkspaceId,
    filters: ListInsightsFilters,
    client: DatabaseClient = this.db,
  ): Promise<InsightRow[]> {
    const { rows } = await client.query<InsightRow>(
      `SELECT id, workspace_id, subject_type, subject_id::text AS subject_id,
              period_date::text, type, severity, body, confidence,
              source_data_ref, prompt_key, prompt_version, is_aggregate_only,
              manager_feedback, feedback_at, created_at
       FROM insights
       WHERE workspace_id          = $1::uuid
         AND ($2::text  IS NULL OR subject_type = $2::text)
         AND ($3::uuid  IS NULL OR subject_id   = $3::uuid)
         AND ($4::text  IS NULL OR type         = $4::text)
         AND ($5::text  IS NULL OR severity     = $5::text)
         AND ($6::date  IS NULL OR period_date >= $6::date)
         AND ($7::date  IS NULL OR period_date <= $7::date)
         AND ($8::uuid  IS NULL OR id < $8::uuid)
       ORDER BY id DESC
       LIMIT LEAST($9::integer, 100)`,
      [
        workspaceId,
        filters.subjectType ?? null,
        filters.subjectId   ?? null,
        filters.type        ?? null,
        filters.severity    ?? null,
        filters.fromDate    ?? null,
        filters.toDate      ?? null,
        filters.cursorId    ?? null,
        filters.pageSize,
      ],
    );
    return rows;
  }

  /**
   * Insight History list (PRD §4.9) — workspace-wide, filterable by type/
   * severity/subject/date range, ordered newest-first by created_at (cursor
   * pagination on (created_at, id), supported by
   * insights_workspace_subject_created_idx from migration 0031).
   *
   * Consent filtering happens here, in SQL, NOT via post-hoc folding:
   * developer-subject rows with is_aggregate_only=true are EXCLUDED entirely
   * unless subject_id = callerMembershipId (self-view exception, PRD §4.9).
   * project/team rows and consented developer rows are always included.
   *
   * @example
   * const rows = await repo.listHistoryForWorkspace(wsId, {
   *   type: 'flag', severity: 'warning', pageSize: 20, callerMembershipId,
   * });
   */
  async listHistoryForWorkspace(
    workspaceId: WorkspaceId,
    filters: ListInsightHistoryFilters,
    client: DatabaseClient = this.db,
  ): Promise<InsightRow[]> {
    const { rows } = await client.query<InsightRow>(
      `SELECT id, workspace_id, subject_type, subject_id::text AS subject_id,
              period_date::text, type, severity, body, confidence,
              source_data_ref, prompt_key, prompt_version, is_aggregate_only,
              manager_feedback, feedback_at, created_at
       FROM insights
       WHERE workspace_id          = $1::uuid
         AND ($2::text  IS NULL OR subject_type = $2::text)
         AND ($3::uuid  IS NULL OR subject_id   = $3::uuid)
         AND ($4::text  IS NULL OR type         = $4::text)
         AND ($5::text  IS NULL OR severity     = $5::text)
         AND ($6::date  IS NULL OR period_date >= $6::date)
         AND ($7::date  IS NULL OR period_date <= $7::date)
         AND (
               $8::timestamptz IS NULL
               OR created_at < $8::timestamptz
               OR (created_at = $8::timestamptz AND id < $9::uuid)
             )
         AND (
               subject_type != 'developer'
               OR is_aggregate_only = FALSE
               OR subject_id = $10::uuid
             )
       ORDER BY created_at DESC, id DESC
       LIMIT LEAST($11::integer, 100)`,
      [
        workspaceId,
        filters.subjectType        ?? null,
        filters.subjectId          ?? null,
        filters.type               ?? null,
        filters.severity           ?? null,
        filters.fromDate           ?? null,
        filters.toDate             ?? null,
        filters.cursorCreatedAt    ?? null,
        filters.cursorId           ?? null,
        filters.callerMembershipId ?? null,
        filters.pageSize,
      ],
    );
    return rows;
  }

  /**
   * Insight History detail (PRD §4.9) — fetches a single insight by ID,
   * applying the same consent filter as {@link listHistoryForWorkspace}:
   * returns null (treated as 404 by the service) for non-consented
   * developer-subject insights unless the caller is that developer
   * (self-view exception).
   *
   * @example
   * const row = await repo.findByIdForViewer(wsId, insightId, callerMembershipId);
   */
  async findByIdForViewer(
    workspaceId: WorkspaceId,
    insightId: string,
    callerMembershipId: MembershipId | undefined,
    client: DatabaseClient = this.db,
  ): Promise<InsightRow | null> {
    const { rows } = await client.query<InsightRow>(
      `SELECT id, workspace_id, subject_type, subject_id::text AS subject_id,
              period_date::text, type, severity, body, confidence,
              source_data_ref, prompt_key, prompt_version, is_aggregate_only,
              manager_feedback, feedback_at, created_at
       FROM insights
       WHERE id = $1::uuid AND workspace_id = $2::uuid
         AND (
               subject_type != 'developer'
               OR is_aggregate_only = FALSE
               OR subject_id = $3::uuid
             )`,
      [insightId, workspaceId, callerMembershipId ?? null],
    );
    return rows[0] ?? null;
  }

  /**
   * Weekly insight summary: count of recognitions/flags/suggestions/anomalies
   * in a date range (PRD §4.9).
   *
   * @example
   * const counts = await repo.countByType(wsId, '2026-06-06', '2026-06-12');
   * // => { recognition: 4, flag: 2, suggestion: 1, anomaly: 0 }
   */
  async countByType(
    workspaceId: WorkspaceId,
    fromDate: string,
    toDate: string,
    client: DatabaseClient = this.db,
  ): Promise<Record<InsightType, number>> {
    const { rows } = await client.query<{ type: InsightType; n: string }>(
      `SELECT type, COUNT(*)::text AS n
       FROM insights
       WHERE workspace_id = $1::uuid
         AND period_date BETWEEN $2::date AND $3::date
       GROUP BY type`,
      [workspaceId, fromDate, toDate],
    );
    const counts: Record<InsightType, number> = { recognition: 0, flag: 0, suggestion: 0, anomaly: 0, workload_balance: 0 };
    for (const row of rows) counts[row.type] = Number(row.n);
    return counts;
  }

  /**
   * Insight History weekly summary (PRD §4.9) — counts of recognitions/
   * flags/suggestions/anomalies created in the past 7 days, compared to the
   * 7 days before that. Buckets by created_at (generation time), not
   * period_date, so "past week" reflects what actually appeared in the feed.
   *
   * Applies the same consent filter as {@link listHistoryForWorkspace}:
   * non-consented developer-subject rows are excluded from both windows
   * unless callerMembershipId matches the subject (self-view exception).
   *
   * @example
   * const { currentWeek, priorWeek } = await repo.countByTypeWithComparison(wsId, callerMembershipId);
   */
  async countByTypeWithComparison(
    workspaceId: WorkspaceId,
    callerMembershipId: MembershipId | undefined,
    client: DatabaseClient = this.db,
  ): Promise<{ currentWeek: WeeklyInsightCounts; priorWeek: WeeklyInsightCounts }> {
    const { rows } = await client.query<{ bucket: 'current' | 'prior'; type: InsightType; n: string }>(
      `SELECT
         CASE
           WHEN created_at >= now() - INTERVAL '7 days' THEN 'current'
           ELSE 'prior'
         END AS bucket,
         type,
         COUNT(*)::text AS n
       FROM insights
       WHERE workspace_id = $1::uuid
         AND created_at  >= now() - INTERVAL '14 days'
         AND created_at  <  now()
         AND (
               subject_type != 'developer'
               OR is_aggregate_only = FALSE
               OR subject_id = $2::uuid
             )
       GROUP BY bucket, type`,
      [workspaceId, callerMembershipId ?? null],
    );

    const empty = (): Record<InsightType, number> => ({ recognition: 0, flag: 0, suggestion: 0, anomaly: 0, workload_balance: 0 });
    const currentCounts = empty();
    const priorCounts   = empty();
    for (const row of rows) {
      if (row.bucket === 'current') currentCounts[row.type] = Number(row.n);
      else priorCounts[row.type] = Number(row.n);
    }

    const { rows: rangeRows } = await client.query<{ now: Date }>(`SELECT now() AS now`);
    const now = rangeRows[0]!.now;
    const toDateStr   = (d: Date) => d.toISOString().slice(0, 10);
    const sevenDaysMs = 7 * 24 * 60 * 60 * 1000;
    const currentFrom = new Date(now.getTime() - sevenDaysMs);
    const priorFrom   = new Date(now.getTime() - 2 * sevenDaysMs);

    return {
      currentWeek: { from: toDateStr(currentFrom), to: toDateStr(now), counts: currentCounts },
      priorWeek:   { from: toDateStr(priorFrom),   to: toDateStr(currentFrom), counts: priorCounts },
    };
  }

  /**
   * Recent insight bodies for a subject — passed to the LLM to avoid
   * repetition (Rules §9.6, llm-provider.interface.ts recentInsightBodies).
   *
   * @example
   * const recent = await repo.recentBodiesForSubject(wsId, 'developer', membershipId, 14);
   */
  async recentBodiesForSubject(
    workspaceId: WorkspaceId,
    subjectType: InsightSubjectType,
    subjectId:   string,
    lookbackDays: number,
    client: DatabaseClient = this.db,
  ): Promise<string[]> {
    const { rows } = await client.query<{ body: string }>(
      `SELECT body
       FROM insights
       WHERE workspace_id = $1::uuid
         AND subject_type = $2::text
         AND subject_id   = $3::uuid
         AND period_date  >= (now() - ($4::int * INTERVAL '1 day'))::date
       ORDER BY created_at DESC
       LIMIT 20`,
      [workspaceId, subjectType, subjectId, lookbackDays],
    );
    return rows.map((r) => r.body);
  }

  /**
   * Records manager feedback (§4.8 — "mark insight as inaccurate") and writes
   * audit_log in the SAME transaction (Rules §4.7.1).
   *
   * @example
   * await repo.recordFeedback({
   *   insightId, workspaceId, actorUserId, feedback: 'inaccurate',
   * }, auditRepo, tx);
   */
  async recordFeedback(
    input: { insightId: string; workspaceId: WorkspaceId; actorUserId: UserId; feedback: ManagerFeedback },
    auditRepo: AuditRepository,
    tx: DatabaseClient,
  ): Promise<InsightRow> {
    const { rows } = await tx.query<InsightRow>(
      `UPDATE insights
       SET manager_feedback = $2::text, feedback_at = now()
       WHERE id = $1::uuid AND workspace_id = $3::uuid
       RETURNING id, workspace_id, subject_type, subject_id::text AS subject_id,
                 period_date::text, type, severity, body, confidence,
                 source_data_ref, prompt_key, prompt_version, is_aggregate_only,
                 manager_feedback, feedback_at, created_at`,
      [input.insightId, input.feedback, input.workspaceId],
    );
    const row = rows[0];
    if (!row) throw new Error('insights feedback update returned no row — insight not found');

    await auditRepo.insert(
      {
        workspaceId: input.workspaceId,
        actorUserId: input.actorUserId,
        actionType:  'insight.feedback_recorded',
        targetType:  'insight',
        targetId:    input.insightId,
        priorState:  { manager_feedback: null },
        newState:    { manager_feedback: input.feedback },
        metadata:    { subject_type: row.subject_type, type: row.type, severity: row.severity },
      },
      tx,
    );

    return row;
  }

  // ---------------------------------------------------------------------------
  // Subject discovery for ai.daily_insights
  // ---------------------------------------------------------------------------

  /**
   * Active developers in the workspace with >= minActiveDays active days
   * (total_commits > 0) in the trailing [fromDate, toDate] window — the
   * "skip generation for developers with fewer than 3 active days" rule.
   *
   * @example
   * const devs = await repo.findEligibleDevelopers(wsId, '2026-05-30', '2026-06-12', 3);
   */
  async findEligibleDevelopers(
    workspaceId: WorkspaceId,
    fromDate: string,
    toDate: string,
    minActiveDays: number,
    client: DatabaseClient = this.db,
  ): Promise<EligibleDeveloperRow[]> {
    const { rows } = await client.query<{ membership_id: MembershipId; full_name: string; active_days: string }>(
      `SELECT m.id AS membership_id, u.full_name,
              COUNT(*) FILTER (WHERE dda.total_commits > 0)::text AS active_days
       FROM memberships m
       JOIN users u ON u.id = m.user_id
       JOIN dev_daily_aggregates dda
         ON dda.membership_id = m.id AND dda.workspace_id = m.workspace_id
       WHERE m.workspace_id = $1::uuid
         AND m.status       = 'active'
         AND m.role         = 'developer'
         AND dda.date BETWEEN $2::date AND $3::date
       GROUP BY m.id, u.full_name
       HAVING COUNT(*) FILTER (WHERE dda.total_commits > 0) >= $4::int`,
      [workspaceId, fromDate, toDate, minActiveDays],
    );
    return rows.map((r) => ({ ...r, active_days: Number(r.active_days) }));
  }

  /**
   * Active projects in the workspace.
   *
   * @example
   * const projects = await repo.findActiveProjects(wsId);
   */
  async findActiveProjects(workspaceId: WorkspaceId, client: DatabaseClient = this.db): Promise<ActiveProjectRow[]> {
    const { rows } = await client.query<ActiveProjectRow>(
      `SELECT id AS project_id, name
       FROM projects
       WHERE workspace_id = $1::uuid AND status = 'active'`,
      [workspaceId],
    );
    return rows;
  }

  /**
   * Open PRs on a project's repositories that have sat open beyond
   * `thresholdHours` with no review activity (PRD §4.4 pr_bottleneck).
   * "No review activity" = `was_reviewed = FALSE AND review_cycles = 0`.
   * Excludes drafts. Ordered oldest-first, capped at 5.
   *
   * @example
   * const stale = await repo.findStalePullRequests(wsId, projId, 72);
   * // => [{ id: '...', title: 'Add billing webhook', opened_at: 2026-06-08T..., age_hours: 96.4 }]
   */
  async findStalePullRequests(
    workspaceId: WorkspaceId,
    projectId: ProjectId,
    thresholdHours: number,
    client: DatabaseClient = this.db,
  ): Promise<Array<{ id: string; title: string; opened_at: Date; age_hours: number }>> {
    const { rows } = await client.query<{ id: string; title: string; opened_at: Date; age_hours: number }>(
      `SELECT p.id, p.title, p.opened_at,
              EXTRACT(EPOCH FROM (now() - p.opened_at)) / 3600 AS age_hours
       FROM pull_requests p
       JOIN project_repos pr ON pr.repository_id = p.repository_id
       WHERE pr.project_id  = $1::uuid
         AND p.workspace_id = $2::uuid
         AND p.state        = 'open'
         AND p.is_draft     = FALSE
         AND p.was_reviewed = FALSE
         AND p.review_cycles = 0
         AND EXTRACT(EPOCH FROM (now() - p.opened_at)) / 3600 >= $3::real
       ORDER BY p.opened_at ASC
       LIMIT 5`,
      [projectId, workspaceId, thresholdHours],
    );
    return rows.map((r) => ({ ...r, age_hours: Number(r.age_hours) }));
  }

  /**
   * @example
   * const template = await repo.getActivePromptTemplate('developer_insight');
   */
  async getActivePromptTemplate(
    key: string,
    client: DatabaseClient = this.db,
  ): Promise<{ id: string; key: string; version: number; body: string } | null> {
    const { rows } = await client.query<{ id: string; key: string; version: number; body: string }>(
      `SELECT id, key, version, body
       FROM prompt_templates
       WHERE key = $1::text AND active = TRUE
       ORDER BY version DESC
       LIMIT 1`,
      [key],
    );
    return rows[0] ?? null;
  }

  // ---------------------------------------------------------------------------
  // insight_generation_runs
  // ---------------------------------------------------------------------------

  /**
   * Idempotent run start — INSERT...ON CONFLICT so re-dispatch of the same
   * (workspace, date) job is safe (Rules §5.2.5, §12.8).
   *
   * @example
   * await repo.startRun(wsId, '2026-06-12');
   */
  async startRun(workspaceId: WorkspaceId, periodDate: string, client: DatabaseClient = this.db): Promise<void> {
    await client.query(
      `INSERT INTO insight_generation_runs (workspace_id, period_date, status, started_at, updated_at)
       VALUES ($1::uuid, $2::date, 'running', now(), now())
       ON CONFLICT (workspace_id, period_date) DO UPDATE SET
         status = 'running', started_at = now(), updated_at = now(), skip_reason = NULL`,
      [workspaceId, periodDate],
    );
  }

  /**
   * @example
   * await repo.completeRun(wsId, '2026-06-12', 7);
   */
  async completeRun(workspaceId: WorkspaceId, periodDate: string, insightsGenerated: number, client: DatabaseClient = this.db): Promise<void> {
    await client.query(
      `UPDATE insight_generation_runs
       SET status = 'complete', insights_generated = $3::smallint, completed_at = now(), updated_at = now()
       WHERE workspace_id = $1::uuid AND period_date = $2::date`,
      [workspaceId, periodDate, insightsGenerated],
    );
  }

  /**
   * @example
   * await repo.skipRun(wsId, '2026-06-12', 'ai_disabled');
   */
  async skipRun(workspaceId: WorkspaceId, periodDate: string, reason: string, client: DatabaseClient = this.db): Promise<void> {
    await client.query(
      `INSERT INTO insight_generation_runs (workspace_id, period_date, status, skip_reason, started_at, completed_at, updated_at)
       VALUES ($1::uuid, $2::date, 'skipped', $3::text, now(), now(), now())
       ON CONFLICT (workspace_id, period_date) DO UPDATE SET
         status = 'skipped', skip_reason = $3::text, completed_at = now(), updated_at = now()`,
      [workspaceId, periodDate, reason],
    );
  }

  /**
   * @example
   * const run = await repo.findRun(wsId, '2026-06-12');
   */
  async findRun(workspaceId: WorkspaceId, periodDate: string, client: DatabaseClient = this.db): Promise<InsightGenerationRunRow | null> {
    const { rows } = await client.query<InsightGenerationRunRow>(
      `SELECT workspace_id, period_date::text, status, skip_reason, insights_generated, started_at, completed_at
       FROM insight_generation_runs
       WHERE workspace_id = $1::uuid AND period_date = $2::date`,
      [workspaceId, periodDate],
    );
    return rows[0] ?? null;
  }

  // ---------------------------------------------------------------------------
  // Insight by ID (for share-pre-check)
  // ---------------------------------------------------------------------------

  /**
   * @example
   * const insight = await repo.findById(wsId, insightId);
   */
  async findById(workspaceId: WorkspaceId, insightId: string, client: DatabaseClient = this.db): Promise<InsightRow | null> {
    const { rows } = await client.query<InsightRow>(
      `SELECT id, workspace_id, subject_type, subject_id::text AS subject_id,
              period_date::text, type, severity, body, confidence,
              source_data_ref, prompt_key, prompt_version, is_aggregate_only,
              manager_feedback, feedback_at, created_at
       FROM insights
       WHERE id = $1::uuid AND workspace_id = $2::uuid`,
      [insightId, workspaceId],
    );
    return rows[0] ?? null;
  }

  // ---------------------------------------------------------------------------
  // Insight shares — "manager edit before share" (PRD §4.8)
  // ---------------------------------------------------------------------------

  /**
   * Persists a manager-edited (or as-is) copy of an insight addressed to a
   * specific developer, and writes audit_log in the SAME transaction
   * (Rules §4.7.1). Caller MUST have already verified via ConsentGuard that
   * the insight's subject is the same named, consenting developer
   * (Rules §4.2.1) — this method performs no consent check itself.
   *
   * @example
   * await repo.insertShare({
   *   workspaceId, insightId, sharedByUserId, sharedWithMembershipId: membershipId,
   *   originalBody: insight.body, editedBody: 'You kept a steady rhythm this week — nice work!',
   * }, auditRepo, tx);
   */
  async insertShare(
    input: {
      workspaceId:            WorkspaceId;
      insightId:              string;
      sharedByUserId:         UserId;
      sharedWithMembershipId: MembershipId;
      originalBody:           string;
      editedBody:             string;
    },
    auditRepo: AuditRepository,
    tx: DatabaseClient,
  ): Promise<InsightShareRow> {
    const { rows } = await tx.query<InsightShareRow>(
      `INSERT INTO insight_shares (
         workspace_id, insight_id, shared_by_user_id, shared_with_membership_id,
         original_body, edited_body
       ) VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::text, $6::text)
       RETURNING id, workspace_id, insight_id::text AS insight_id, shared_by_user_id::text AS shared_by_user_id,
                 shared_with_membership_id, original_body, edited_body, created_at`,
      [
        input.workspaceId,
        input.insightId,
        input.sharedByUserId,
        input.sharedWithMembershipId,
        input.originalBody,
        input.editedBody,
      ],
    );
    const row = rows[0];
    if (!row) throw new Error('insight_shares insert returned no row — invariant violation');

    await auditRepo.insert(
      {
        workspaceId: input.workspaceId,
        actorUserId: input.sharedByUserId,
        actionType:  'insight.shared',
        targetType:  'insight',
        targetId:    input.insightId,
        priorState:  null,
        newState:    { shared_with_membership_id: input.sharedWithMembershipId, edited: input.editedBody !== input.originalBody },
        metadata:    {},
      },
      tx,
    );

    return row;
  }

  /**
   * Lists insight shares addressed to a developer (their own "shared with
   * me" view, PRD §9). Cursor-paginated on `id`.
   *
   * @example
   * const shares = await repo.listSharedWithMembership(wsId, membershipId, { pageSize: 20 });
   */
  async listSharedWithMembership(
    workspaceId: WorkspaceId,
    membershipId: MembershipId,
    filters: { cursorId?: string; pageSize: number },
    client: DatabaseClient = this.db,
  ): Promise<InsightShareRow[]> {
    const { rows } = await client.query<InsightShareRow>(
      `SELECT id, workspace_id, insight_id::text AS insight_id, shared_by_user_id::text AS shared_by_user_id,
              shared_with_membership_id, original_body, edited_body, created_at
       FROM insight_shares
       WHERE workspace_id = $1::uuid
         AND shared_with_membership_id = $2::uuid
         AND ($3::uuid IS NULL OR id < $3::uuid)
       ORDER BY id DESC
       LIMIT LEAST($4::integer, 100)`,
      [workspaceId, membershipId, filters.cursorId ?? null, filters.pageSize],
    );
    return rows;
  }

  // ---------------------------------------------------------------------------
  // Prompt version analytics (PRD §4.8 — rank prompt versions by accuracy)
  // ---------------------------------------------------------------------------

  /**
   * @example
   * const rows = await repo.getPromptVersionAccuracy(wsId);
   * // => [{ prompt_key: 'developer_insight', prompt_version: 1, total_insights: 42, feedback_count: 10, accurate_count: 8, inaccurate_count: 2, accuracy_rate: 0.8 }, ...]
   */
  async getPromptVersionAccuracy(workspaceId: WorkspaceId, client: DatabaseClient = this.db): Promise<PromptVersionAccuracyRow[]> {
    const { rows } = await client.query<{
      prompt_key: string; prompt_version: number; total_insights: string;
      feedback_count: string; accurate_count: string; inaccurate_count: string;
      accuracy_rate: string | null;
    }>(
      `SELECT prompt_key, prompt_version, total_insights, feedback_count,
              accurate_count, inaccurate_count, accuracy_rate
       FROM prompt_version_accuracy
       WHERE workspace_id = $1::uuid
       ORDER BY prompt_key ASC, prompt_version DESC`,
      [workspaceId],
    );
    return rows.map((r) => ({
      prompt_key:       r.prompt_key,
      prompt_version:   r.prompt_version,
      total_insights:   Number(r.total_insights),
      feedback_count:   Number(r.feedback_count),
      accurate_count:   Number(r.accurate_count),
      inaccurate_count: Number(r.inaccurate_count),
      accuracy_rate:    r.accuracy_rate !== null ? Number(r.accuracy_rate) : null,
    }));
  }
}

/** Re-export for service/worker convenience. */
export type { DatabaseTransaction };
export type { ProjectId, MembershipId };
