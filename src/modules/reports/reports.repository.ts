/**
 * ReportsRepository — Module 5.1 Daily Report Engine (migration 0033).
 *
 * Owns reads/writes for `reports`, `report_sections`, and `report_runs`.
 * All mutating methods accept a `tx: DatabaseClient` and must be called
 * inside `withTransaction` (Rules §5.4, §4.7.1) so the audit_log write in
 * ReportsService lands in the same transaction as the status change.
 *
 * Source-data read methods (lower half of this file) are plain SELECTs
 * against pre-computed Module 3/4 aggregate tables — no writes, no
 * transaction required.
 */

import type { DatabaseClient } from '../../shared/db/types.js';
import type { WorkspaceId, MembershipId } from '../../shared/types/branded.js';

export type ReportId = string & { readonly __brand: 'ReportId' };
export type ReportType = 'daily' | 'weekly';
export type ReportStatus = 'pending' | 'generating' | 'delivered' | 'failed' | 'skipped' | 'deleted';
export type ReportDeliveryStatus = 'pending' | 'sent' | 'delivered' | 'failed' | 'bounced';
export type ReportDeliveryChannel = 'email' | 'in_app';
export type ReportSectionKey =
  // daily (Module 5)
  | 'header' | 'per_member' | 'aggregate' | 'project_summary' | 'highlight' | 'risk_flags'
  // weekly digest (Module 6.1)
  | 'weekly_team_summary' | 'weekly_per_member' | 'weekly_aggregate'
  | 'weekly_highlight' | 'weekly_heartbeat'
  // weekly manager summary (Module 6.2)
  | 'weekly_manager_velocity' | 'weekly_manager_top_contributor'
  | 'weekly_manager_most_improved' | 'weekly_manager_project_momentum'
  | 'weekly_manager_pr_health' | 'weekly_manager_wow_chart'
  // Module 15.4 — Workload Balance (Growth plan only)
  | 'weekly_workload_balance';

export interface ReportMetadata {
  holiday:       boolean;
  holidayReason: string | null;
  coveredDates:  string[];
  leave:         Array<{ membershipId: string; startDate: string; endDate: string }>;
}

export interface ReportRow {
  id:                   ReportId;
  workspace_id:         WorkspaceId;
  type:                 ReportType;
  period_date:          string; // 'YYYY-MM-DD'
  status:               ReportStatus;
  error:                string | null;
  retry_count:          number;
  generated_at:         Date | null;
  created_at:           Date;
  updated_at:           Date;
  metadata:             ReportMetadata;
  covered_dates:        string[];
  skip_reason:          string | null;
  artifact_url:         string | null;
  deleted_at:           Date | null;
  deleted_by_user_id:   string | null;
}

/** ReportRow extended with delivery aggregate counts (from report_deliveries LEFT JOIN). */
export interface ReportRowWithCounts extends ReportRow {
  delivery_count:         number;
  delivery_failure_count: number;
}

export interface ReportDeliveryRow {
  id:                string;
  recipient_user_id: string;
  recipient_name:    string;
  channel:           ReportDeliveryChannel;
  status:            ReportDeliveryStatus;
  error_detail:      string | null;
  attempted_at:      Date | null;
  delivered_at:      Date | null;
  created_at:        Date;
}

export interface SoftDeletedReportRow {
  id:                  ReportId;
  workspace_id:        WorkspaceId;
  type:                ReportType;
  period_date:         string;
  status:              'deleted';
  deleted_at:          Date;
  deleted_by_user_id:  string;
}

export interface ReportSectionRow {
  id:          string;
  report_id:   ReportId;
  section_key: ReportSectionKey;
  payload:     Record<string, unknown>;
  ordinal:     number;
  created_at:  Date;
}

export type ReportRunStatus = 'pending' | 'running' | 'complete' | 'failed' | 'skipped';

export interface ReportRunRow {
  workspace_id:  WorkspaceId;
  type:          ReportType;
  period_date:   string;
  status:        ReportRunStatus;
  report_id:     ReportId | null;
  attempt_count: number;
  last_error:    string | null;
  started_at:    Date | null;
  finished_at:   Date | null;
  created_at:    Date;
  updated_at:    Date;
  covered_dates: string[];
  skip_reason:   string | null;
}

export class ReportsRepository {
  constructor(private readonly db: DatabaseClient) {}

  // ──────────────────────────────────────────────────────────────────────────
  // reports
  // ──────────────────────────────────────────────────────────────────────────

  /**
   * Idempotently creates the `reports` row for (workspace, type, period_date)
   * in 'pending' status. If a row already exists (replay / re-trigger), it is
   * returned unchanged — callers must check `status` to decide whether to
   * proceed with generation (Rules §5.2.5 idempotency).
   *
   * @example
   * const report = await repo.findOrCreate(
   *   { workspaceId: wsId, type: 'daily', periodDate: '2026-06-13' }, tx,
   * );
   */
  async findOrCreate(
    input: { workspaceId: WorkspaceId; type: ReportType; periodDate: string },
    tx:    DatabaseClient,
  ): Promise<ReportRow> {
    const { rows } = await tx.query<ReportRow>(
      `INSERT INTO reports (workspace_id, type, period_date, status)
       VALUES ($1::uuid, $2::text, $3::date, 'pending')
       ON CONFLICT (workspace_id, type, period_date) DO UPDATE SET
         updated_at = reports.updated_at
       RETURNING id, workspace_id, type, period_date::text, status, error,
                 retry_count, generated_at, created_at, updated_at,
                 metadata, covered_dates::text[], skip_reason,
                 artifact_url, deleted_at, deleted_by_user_id`,
      [input.workspaceId, input.type, input.periodDate],
    );
    const row = rows[0];
    if (!row) throw new Error('reports findOrCreate returned no row');
    return row;
  }

  async findById(id: ReportId, workspaceId: WorkspaceId, client: DatabaseClient = this.db): Promise<ReportRow | null> {
    const { rows } = await client.query<ReportRow>(
      `SELECT id, workspace_id, type, period_date::text, status, error,
              retry_count, generated_at, created_at, updated_at,
              metadata, covered_dates::text[], skip_reason,
              artifact_url, deleted_at, deleted_by_user_id
       FROM reports WHERE id = $1::uuid AND workspace_id = $2::uuid`,
      [id, workspaceId],
    );
    return rows[0] ?? null;
  }

  /**
   * Finds the report (if any) that covers `isoDate` — either as its
   * `period_date` or within its `covered_dates` array (e.g. a Monday report
   * that rolled forward a held Saturday/Sunday). Used by the admin regenerate
   * endpoint to redirect a Sat/Sun regenerate request to the Monday report.
   *
   * @example
   * const row = await repo.findByCoveredDate(wsId, 'daily', '2026-06-13');
   */
  async findByCoveredDate(
    workspaceId: WorkspaceId,
    type:        ReportType,
    isoDate:     string,
    client: DatabaseClient = this.db,
  ): Promise<ReportRow | null> {
    const { rows } = await client.query<ReportRow>(
      `SELECT id, workspace_id, type, period_date::text, status, error,
              retry_count, generated_at, created_at, updated_at,
              metadata, covered_dates::text[], skip_reason,
              artifact_url, deleted_at, deleted_by_user_id
       FROM reports
       WHERE workspace_id = $1::uuid AND type = $2::text
         AND (period_date = $3::date OR $3::date = ANY(covered_dates))
       LIMIT 1`,
      [workspaceId, type, isoDate],
    );
    return rows[0] ?? null;
  }

  /**
   * Lists reports for a workspace, newest period_date first, cursor-paginated
   * on `period_date`. Returns delivery aggregate counts per report row.
   * Enforces retention cutoff and excludes soft-deleted reports (Rules §4.1).
   *
   * `retentionCutoffDate` is the earliest period_date to include, computed by
   * the caller as `(now() - (retention_months * INTERVAL '1 month'))::date`.
   *
   * @example
   * const rows = await repo.listForWorkspace(wsId, {
   *   type: 'daily', status: 'delivered', retentionCutoffDate: '2025-07-10',
   *   cursorPeriodDate: '2026-06-10', pageSize: 21,
   * });
   */
  async listForWorkspace(
    workspaceId: WorkspaceId,
    filters: {
      type?:               ReportType;
      fromPeriodDate?:     string;
      toPeriodDate?:       string;
      status?:             ReportStatus;
      cursorPeriodDate?:   string;
      retentionCutoffDate: string;
      pageSize:            number;
    },
    client: DatabaseClient = this.db,
  ): Promise<ReportRowWithCounts[]> {
    const { rows } = await client.query<ReportRowWithCounts>(
      `SELECT
         r.id, r.workspace_id, r.type, r.period_date::text, r.status, r.error,
         r.retry_count, r.generated_at, r.created_at, r.updated_at,
         r.metadata, r.covered_dates::text[], r.skip_reason,
         r.artifact_url, r.deleted_at, r.deleted_by_user_id,
         COUNT(rd.id)::int                                                   AS delivery_count,
         COUNT(rd.id) FILTER (WHERE rd.status IN ('failed', 'bounced'))::int AS delivery_failure_count
       FROM reports r
       LEFT JOIN report_deliveries rd ON rd.report_id = r.id
       WHERE r.workspace_id = $1::uuid
         AND r.status      != 'deleted'
         AND r.period_date >= $7::date
         AND ($2::text IS NULL OR r.type        = $2::text)
         AND ($3::date IS NULL OR r.period_date >= $3::date)
         AND ($4::date IS NULL OR r.period_date <= $4::date)
         AND ($5::date IS NULL OR r.period_date <  $5::date)
         AND ($6::text IS NULL OR r.status      = $6::text)
       GROUP BY r.id
       ORDER BY r.period_date DESC
       LIMIT LEAST($8::integer, 100)`,
      [
        workspaceId,
        filters.type   ?? null,
        filters.fromPeriodDate  ?? null,
        filters.toPeriodDate    ?? null,
        filters.cursorPeriodDate ?? null,
        filters.status ?? null,
        filters.retentionCutoffDate,
        filters.pageSize,
      ],
    );
    return rows;
  }

  /**
   * Returns all delivery rows for one report ordered by created_at ASC.
   * Used by the detail endpoint to build `deliverySummary`.
   *
   * @example
   * const deliveries = await repo.findDeliveriesByReportId(reportId);
   */
  async findDeliveriesByReportId(
    reportId: ReportId,
    client: DatabaseClient = this.db,
  ): Promise<ReportDeliveryRow[]> {
    const { rows } = await client.query<ReportDeliveryRow>(
      `SELECT
         rd.id,
         rd.recipient_user_id,
         u.full_name    AS recipient_name,
         rd.channel,
         rd.status,
         rd.error_detail,
         rd.attempted_at,
         rd.delivered_at,
         rd.created_at
       FROM report_deliveries rd
       JOIN users u ON u.id = rd.recipient_user_id
       WHERE rd.report_id = $1::uuid
       ORDER BY rd.created_at ASC`,
      [reportId],
    );
    return rows;
  }

  /**
   * Soft-deletes a report: sets status='deleted', deleted_at=now(),
   * deleted_by_user_id. Returns the updated row, or null when the report does
   * not exist in this workspace or is already deleted (idempotency guard in SQL:
   * WHERE status != 'deleted').
   *
   * MUST be called inside a transaction so the matching audit_log INSERT lands
   * in the same transaction (Rules §4.7.1).
   *
   * @example
   * const deleted = await repo.softDelete(reportId, workspaceId, actorUserId, tx);
   * if (!deleted) throw new AppError('REPORT_NOT_FOUND', { reportId });
   */
  async softDelete(
    id:           ReportId,
    workspaceId:  WorkspaceId,
    actorUserId:  string,
    tx:           DatabaseClient,
  ): Promise<SoftDeletedReportRow | null> {
    const { rows } = await tx.query<SoftDeletedReportRow>(
      `UPDATE reports
       SET
         status             = 'deleted',
         deleted_at         = now(),
         deleted_by_user_id = $3::uuid,
         updated_at         = now()
       WHERE id           = $1::uuid
         AND workspace_id = $2::uuid
         AND status      != 'deleted'
       RETURNING
         id, workspace_id, type, period_date::text,
         status, deleted_at, deleted_by_user_id`,
      [id, workspaceId, actorUserId],
    );
    return rows[0] ?? null;
  }

  /**
   * Transitions a report's status. When `status = 'failed'`, `error` should
   * be set; on a successful 'delivered' transition, `error` is cleared and
   * `generated_at` is stamped. When `status = 'skipped'`, `skipReason` should
   * be set (e.g. `'plan_not_eligible'` — Module 5.2 plan gating).
   *
   * @example
   * await repo.updateStatus(reportId, { status: 'generating' }, tx);
   * await repo.updateStatus(reportId, { status: 'delivered', generatedAt: new Date() }, tx);
   * await repo.updateStatus(reportId, { status: 'failed', error: 'AI provider timeout', incrementRetry: true }, tx);
   * await repo.updateStatus(reportId, { status: 'skipped', skipReason: 'plan_not_eligible' }, tx);
   */
  async updateStatus(
    id: ReportId,
    input: { status: ReportStatus; error?: string | null; generatedAt?: Date; incrementRetry?: boolean; skipReason?: string | null },
    tx: DatabaseClient,
  ): Promise<ReportRow> {
    const { rows } = await tx.query<ReportRow>(
      `UPDATE reports
       SET status       = $2::text,
           error         = CASE WHEN $2::text = 'failed' THEN $3::text ELSE NULL END,
           retry_count   = retry_count + CASE WHEN $4::boolean THEN 1 ELSE 0 END,
           generated_at  = CASE WHEN $2::text = 'delivered' THEN COALESCE($5::timestamptz, now()) ELSE generated_at END,
           skip_reason   = CASE WHEN $2::text = 'skipped' THEN $6::text ELSE NULL END,
           updated_at    = now()
       WHERE id = $1::uuid
       RETURNING id, workspace_id, type, period_date::text, status, error,
                 retry_count, generated_at, created_at, updated_at,
                 metadata, covered_dates::text[], skip_reason,
                 artifact_url, deleted_at, deleted_by_user_id`,
      [id, input.status, input.error ?? null, input.incrementRetry ?? false, input.generatedAt ?? null, input.skipReason ?? null],
    );
    const row = rows[0];
    if (!row) throw new Error(`reports.updateStatus: report ${id} not found`);
    return row;
  }

  /**
   * Sets `metadata` (holiday/leave context) and `covered_dates` (the full set
   * of calendar dates this report's sections were aggregated from — PRD
   * §5.5). Called once per generation, alongside `replaceSections`, inside
   * the same transaction.
   *
   * @example
   * await repo.updateMetadata(reportId, {
   *   metadata: { holiday: true, holidayReason: 'Gandhi Jayanti', coveredDates: ['2026-06-13'], leave: [] },
   *   coveredDates: ['2026-06-13'],
   * }, tx);
   */
  async updateMetadata(
    id: ReportId,
    input: { metadata: ReportMetadata; coveredDates: string[] },
    tx: DatabaseClient,
  ): Promise<void> {
    await tx.query(
      `UPDATE reports
       SET metadata = $2::jsonb, covered_dates = $3::date[], updated_at = now()
       WHERE id = $1::uuid`,
      [id, JSON.stringify(input.metadata), input.coveredDates],
    );
  }

  // ──────────────────────────────────────────────────────────────────────────
  // report_sections
  // ──────────────────────────────────────────────────────────────────────────

  /**
   * Replaces all sections for a report (delete + bulk insert), used when
   * (re)generating a report so a retry never leaves stale sections behind.
   * Must run inside the same transaction as the status transition to
   * 'delivered'.
   *
   * @example
   * await repo.replaceSections(reportId, [
   *   { sectionKey: 'header', payload: {...}, ordinal: 0 },
   *   { sectionKey: 'per_member', payload: {...}, ordinal: 1 },
   * ], tx);
   */
  async replaceSections(
    reportId: ReportId,
    sections: Array<{ sectionKey: ReportSectionKey; payload: Record<string, unknown>; ordinal: number }>,
    tx: DatabaseClient,
  ): Promise<void> {
    await tx.query(`DELETE FROM report_sections WHERE report_id = $1::uuid`, [reportId]);
    if (sections.length === 0) return;

    const values: string[] = [];
    const params: unknown[] = [reportId];
    sections.forEach((s, i) => {
      const base = params.length;
      values.push(`($1::uuid, $${base + 1}::text, $${base + 2}::jsonb, $${base + 3}::smallint)`);
      params.push(s.sectionKey, JSON.stringify(s.payload), s.ordinal);
    });

    await tx.query(
      `INSERT INTO report_sections (report_id, section_key, payload, ordinal)
       VALUES ${values.join(', ')}`,
      params,
    );
  }

  async findSectionsByReportId(reportId: ReportId, client: DatabaseClient = this.db): Promise<ReportSectionRow[]> {
    const { rows } = await client.query<ReportSectionRow>(
      `SELECT id, report_id, section_key, payload, ordinal, created_at
       FROM report_sections
       WHERE report_id = $1::uuid
       ORDER BY ordinal ASC`,
      [reportId],
    );
    return rows;
  }

  // ──────────────────────────────────────────────────────────────────────────
  // report_runs
  // ──────────────────────────────────────────────────────────────────────────

  /**
   * Idempotently creates (or returns existing) the report_runs row for
   * (workspace, type, period_date). This is the single idempotency gate the
   * worker checks before doing any generation work (Rules §5.2.5).
   *
   * @example
   * const run = await repo.findOrCreateRun({ workspaceId: wsId, type: 'daily', periodDate: '2026-06-13' }, tx);
   */
  async findOrCreateRun(
    input: { workspaceId: WorkspaceId; type: ReportType; periodDate: string },
    tx:    DatabaseClient,
  ): Promise<ReportRunRow> {
    const { rows } = await tx.query<ReportRunRow>(
      `INSERT INTO report_runs (workspace_id, type, period_date, status)
       VALUES ($1::uuid, $2::text, $3::date, 'pending')
       ON CONFLICT (workspace_id, type, period_date) DO UPDATE SET
         updated_at = report_runs.updated_at
       RETURNING workspace_id, type, period_date::text, status, report_id,
                 attempt_count, last_error, started_at, finished_at, created_at, updated_at,
                 covered_dates::text[], skip_reason`,
      [input.workspaceId, input.type, input.periodDate],
    );
    const row = rows[0];
    if (!row) throw new Error('report_runs findOrCreateRun returned no row');
    return row;
  }

  async findRun(
    workspaceId: WorkspaceId,
    type: ReportType,
    periodDate: string,
    client: DatabaseClient = this.db,
  ): Promise<ReportRunRow | null> {
    const { rows } = await client.query<ReportRunRow>(
      `SELECT workspace_id, type, period_date::text, status, report_id,
              attempt_count, last_error, started_at, finished_at, created_at, updated_at,
              covered_dates::text[], skip_reason
       FROM report_runs
       WHERE workspace_id = $1::uuid AND type = $2::text AND period_date = $3::date`,
      [workspaceId, type, periodDate],
    );
    return rows[0] ?? null;
  }

  /**
   * Marks a run as 'running' and increments attempt_count. Called at the
   * start of each generation attempt (including retries).
   */
  async markRunStarted(
    workspaceId: WorkspaceId, type: ReportType, periodDate: string, tx: DatabaseClient,
  ): Promise<ReportRunRow> {
    const { rows } = await tx.query<ReportRunRow>(
      `UPDATE report_runs
       SET status = 'running', attempt_count = attempt_count + 1,
           started_at = now(), last_error = NULL, updated_at = now()
       WHERE workspace_id = $1::uuid AND type = $2::text AND period_date = $3::date
       RETURNING workspace_id, type, period_date::text, status, report_id,
                 attempt_count, last_error, started_at, finished_at, created_at, updated_at,
                 covered_dates::text[]`,
      [workspaceId, type, periodDate],
    );
    const row = rows[0];
    if (!row) throw new Error('report_runs markRunStarted: row not found');
    return row;
  }

  /** Marks a run 'complete', links the produced report_id, and records the covered_dates. */
  async markRunComplete(
    workspaceId: WorkspaceId, type: ReportType, periodDate: string, reportId: ReportId,
    coveredDates: string[], tx: DatabaseClient,
  ): Promise<void> {
    await tx.query(
      `UPDATE report_runs
       SET status = 'complete', report_id = $4::uuid, covered_dates = $5::date[],
           finished_at = now(), updated_at = now()
       WHERE workspace_id = $1::uuid AND type = $2::text AND period_date = $3::date`,
      [workspaceId, type, periodDate, reportId, coveredDates],
    );
  }

  /**
   * Marks the run for a held weekend date (Saturday/Sunday whose activity was
   * rolled into Monday) as 'complete', pointing at the Monday report that
   * absorbed it. Ensures `report_runs` never shows Sat/Sun as
   * pending/failed and a future trigger for that exact date short-circuits
   * via the idempotency gate (Rules §5.2.5, §12.8).
   *
   * @example
   * await repo.markRunRolledForward(wsId, 'daily', '2026-06-13', mondayReportId, ['2026-06-13','2026-06-14','2026-06-15'], tx);
   */
  async markRunRolledForward(
    workspaceId: WorkspaceId, type: ReportType, periodDate: string, reportId: ReportId,
    coveredDates: string[], tx: DatabaseClient,
  ): Promise<void> {
    await tx.query(
      `INSERT INTO report_runs (workspace_id, type, period_date, status, report_id, covered_dates, finished_at)
       VALUES ($1::uuid, $2::text, $3::date, 'complete', $4::uuid, $5::date[], now())
       ON CONFLICT (workspace_id, type, period_date) DO UPDATE SET
         status = 'complete', report_id = $4::uuid, covered_dates = $5::date[],
         finished_at = now(), updated_at = now()`,
      [workspaceId, type, periodDate, reportId, coveredDates],
    );
  }

  /** Marks a run 'failed' with a user-safe error summary (Rules §8.4.5). */
  async markRunFailed(
    workspaceId: WorkspaceId, type: ReportType, periodDate: string, error: string, tx: DatabaseClient,
  ): Promise<void> {
    await tx.query(
      `UPDATE report_runs
       SET status = 'failed', last_error = $4::text, finished_at = now(), updated_at = now()
       WHERE workspace_id = $1::uuid AND type = $2::text AND period_date = $3::date`,
      [workspaceId, type, periodDate, error],
    );
  }

  /**
   * Marks a run 'skipped', linking the skipped `reports` row and recording
   * `skipReason` (e.g. `'plan_not_eligible'` — Module 5.2 plan gating: daily
   * reports are Starter/Growth only, Free plan gets weekly only).
   *
   * @example
   * await repo.markRunSkipped(wsId, 'daily', '2026-06-13', reportId, 'plan_not_eligible', tx);
   */
  async markRunSkipped(
    workspaceId: WorkspaceId, type: ReportType, periodDate: string, reportId: ReportId, skipReason: string, tx: DatabaseClient,
  ): Promise<void> {
    await tx.query(
      `UPDATE report_runs
       SET status = 'skipped', report_id = $4::uuid, skip_reason = $5::text,
           finished_at = now(), updated_at = now()
       WHERE workspace_id = $1::uuid AND type = $2::text AND period_date = $3::date`,
      [workspaceId, type, periodDate, reportId, skipReason],
    );
  }

  // ──────────────────────────────────────────────────────────────────────────
  // Source-data reads for report composition (Module 5.2 / 5.3 sections)
  // ──────────────────────────────────────────────────────────────────────────

  /**
   * One row per active developer membership with their dev_daily_aggregates
   * SUMMED across `periodDates` (LEFT JOIN — zero-activity members still
   * appear with zero metrics) plus the latest commit_context_scores within
   * the range.
   *
   * Source for the Module 5.2 "per-member" and Module 5.3 "developer card"
   * sections. Consent filtering happens in the service layer — this query
   * intentionally returns all active developers; ConsentGuard decides which
   * rows get named vs. folded into the aggregate section.
   *
   * For a normal single-day report, `periodDates = [periodDate]`. For a
   * Monday report that rolled forward a held weekend, `periodDates` is
   * `[Saturday, Sunday, Monday]` (PRD §5.5) — summing here is what prevents
   * the same commit from being double-counted across separate report rows,
   * since each calendar date's activity is aggregated into exactly one
   * report.
   *
   * @example
   * const rows = await repo.findMemberDailyData(wsId, ['2026-06-13']);
   * const rolled = await repo.findMemberDailyData(wsId, ['2026-06-13','2026-06-14','2026-06-15']);
   */
  async findMemberDailyData(
    workspaceId:  WorkspaceId,
    periodDates:  string[],
    client: DatabaseClient = this.db,
  ): Promise<MemberDailyDataRow[]> {
    const { rows } = await client.query<MemberDailyDataRow>(
      `SELECT
         m.id AS membership_id,
         u.full_name,
         COALESCE(SUM(dda.total_commits), 0)::int        AS total_commits,
         COALESCE(SUM(dda.lines_added), 0)::int          AS lines_added,
         COALESCE(SUM(dda.lines_removed), 0)::int        AS lines_removed,
         COALESCE(SUM(dda.files_touched), 0)::int        AS files_touched,
         COALESCE(MAX(dda.projects_touched), 0)::int     AS projects_touched,
         COALESCE(SUM(dda.prs_opened), 0)::int           AS prs_opened,
         COALESCE(SUM(dda.prs_merged), 0)::int           AS prs_merged,
         COALESCE(SUM(dda.reviews_submitted), 0)::int    AS reviews_submitted,
         MIN(dda.first_commit_at)                        AS first_commit_at,
         MAX(dda.last_commit_at)                         AS last_commit_at,
         (SELECT ccs.score
            FROM commit_context_scores ccs
           WHERE ccs.membership_id = m.id AND ccs.workspace_id = m.workspace_id
             AND ccs.date = ANY($2::date[])
           ORDER BY ccs.date DESC LIMIT 1)                AS score,
         (SELECT ccs.consistency
            FROM commit_context_scores ccs
           WHERE ccs.membership_id = m.id AND ccs.workspace_id = m.workspace_id
             AND ccs.date = ANY($2::date[])
           ORDER BY ccs.date DESC LIMIT 1)                AS consistency,
         (SELECT ccs.depth
            FROM commit_context_scores ccs
           WHERE ccs.membership_id = m.id AND ccs.workspace_id = m.workspace_id
             AND ccs.date = ANY($2::date[])
           ORDER BY ccs.date DESC LIMIT 1)                AS depth,
         (SELECT ccs.message_quality
            FROM commit_context_scores ccs
           WHERE ccs.membership_id = m.id AND ccs.workspace_id = m.workspace_id
             AND ccs.date = ANY($2::date[])
           ORDER BY ccs.date DESC LIMIT 1)                AS message_quality,
         (SELECT ccs.review_participation
            FROM commit_context_scores ccs
           WHERE ccs.membership_id = m.id AND ccs.workspace_id = m.workspace_id
             AND ccs.date = ANY($2::date[])
           ORDER BY ccs.date DESC LIMIT 1)                AS review_participation,
         (SELECT ccs.spread
            FROM commit_context_scores ccs
           WHERE ccs.membership_id = m.id AND ccs.workspace_id = m.workspace_id
             AND ccs.date = ANY($2::date[])
           ORDER BY ccs.date DESC LIMIT 1)                AS spread
       FROM memberships m
       JOIN users u ON u.id = m.user_id
       LEFT JOIN dev_daily_aggregates dda
         ON dda.membership_id = m.id AND dda.workspace_id = m.workspace_id AND dda.date = ANY($2::date[])
       WHERE m.workspace_id = $1::uuid
         AND m.status       = 'active'
         AND m.role         = 'developer'
       GROUP BY m.id, u.full_name
       ORDER BY u.full_name ASC`,
      [workspaceId, periodDates],
    );
    return rows;
  }

  /**
   * Per-project rollups SUMMED across `periodDates` from `project_aggregates`
   * (period_type = 'daily'). Source for the Module 5.2 "project summary"
   * section. Project-level data has no individual consent gating.
   *
   * @example
   * const rows = await repo.findProjectSummary(wsId, ['2026-06-13']);
   */
  async findProjectSummary(
    workspaceId: WorkspaceId,
    periodDates: string[],
    client: DatabaseClient = this.db,
  ): Promise<ProjectSummaryRow[]> {
    const { rows } = await client.query<ProjectSummaryRow>(
      `SELECT
         p.id AS project_id,
         p.name,
         COALESCE(SUM(pa.total_commits), 0)::int          AS total_commits,
         COALESCE(SUM(pa.total_lines_changed), 0)::int    AS total_lines_changed,
         COALESCE(MAX(pa.active_contributors), 0)::int    AS active_contributors,
         COALESCE(SUM(pa.prs_opened), 0)::int             AS prs_opened,
         COALESCE(SUM(pa.prs_merged), 0)::int             AS prs_merged,
         CASE WHEN SUM(pa.avg_pr_cycle_time_seconds) IS NULL THEN NULL
              ELSE (AVG(pa.avg_pr_cycle_time_seconds))::int END AS avg_pr_cycle_time_seconds,
         MAX(pa.oldest_open_pr_age_days)                  AS oldest_open_pr_age_days
       FROM projects p
       LEFT JOIN project_aggregates pa
         ON pa.project_id = p.id AND pa.period_type = 'daily' AND pa.period_start = ANY($2::date[])
       WHERE p.workspace_id = $1::uuid AND p.status = 'active'
       GROUP BY p.id, p.name
       ORDER BY p.name ASC`,
      [workspaceId, periodDates],
    );
    return rows;
  }

  /**
   * Insights (Module 4) with severity 'warning' or 'critical' for any date in
   * `periodDates`. Source for the Module 5.2 "risk flags" section.
   * `is_aggregate_only` is passed through so the service can apply consent
   * rules per row (developer-subject insights still need a consent check
   * before the developer's name is shown).
   *
   * UNIONs in rule-based anomalies (Module 8, migration 0045) alongside
   * AI-generated insights (PRD §8.5 — "queued for the next Module 5.2 daily
   * report risk_flags section"). Only severity='warning', unacknowledged
   * anomalies are included — critical anomalies are already delivered via
   * immediate notification (§8.5) and would be redundant here; acknowledged
   * anomalies are excluded by design (acknowledgment-based deduplication,
   * PRD §8.5). Anomalies have no AI confidence score (they are deterministic,
   * rule-based detections) so `confidence` is hardcoded 'high' and
   * `is_aggregate_only` is always FALSE here — the report SERVICE applies
   * the same per-row consent check as insights, using `subject_id` for
   * subject_type='developer' anomaly rows exactly as it does for insights.
   * `period_date` is derived from `detected_at` (workspace-local calendar
   * date), since anomalies have no period_date column.
   *
   * @example
   * const rows = await repo.findRiskFlags(wsId, ['2026-06-13']);
   */
  async findRiskFlags(
    workspaceId: WorkspaceId,
    periodDates: string[],
    client: DatabaseClient = this.db,
  ): Promise<RiskFlagRow[]> {
    const { rows } = await client.query<RiskFlagRow>(
      `SELECT id, subject_type, subject_id, type, severity, body,
              confidence, is_aggregate_only, period_date::text,
              NULL::jsonb AS detail, NULL::text AS anomaly_type
       FROM insights
       WHERE workspace_id = $1::uuid
         AND period_date  = ANY($2::date[])
         AND severity IN ('warning', 'critical')

       UNION ALL

       SELECT id,
              CASE subject_type WHEN 'workspace' THEN 'team' ELSE subject_type END AS subject_type,
              subject_id,
              'anomaly' AS type,
              severity,
              type || ' anomaly detected' AS body,
              'high' AS confidence,
              FALSE AS is_aggregate_only,
              detected_at::date::text AS period_date,
              detail,
              type AS anomaly_type
       FROM anomalies
       WHERE workspace_id  = $1::uuid
         AND detected_at::date = ANY($2::date[])
         AND severity      = 'warning'
         AND acknowledged  = FALSE

       ORDER BY severity DESC, period_date ASC`,
      [workspaceId, periodDates],
    );
    return rows;
  }

  /**
   * One-line AI summary insight (type='recognition' or 'suggestion',
   * severity='info', highest confidence) per developer across `periodDates` —
   * source for the "AI summary" field in the per-member section. When
   * multiple dates qualify (rolled-forward weekend), the most recent date's
   * summary wins.
   *
   * @example
   * const map = await repo.findMemberSummaries(wsId, ['2026-06-13']);
   */
  async findMemberSummaries(
    workspaceId: WorkspaceId,
    periodDates: string[],
    client: DatabaseClient = this.db,
  ): Promise<Array<{ subject_id: MembershipId; body: string }>> {
    const { rows } = await client.query<{ subject_id: MembershipId; body: string }>(
      `SELECT DISTINCT ON (subject_id) subject_id, body
       FROM insights
       WHERE workspace_id  = $1::uuid
         AND period_date   = ANY($2::date[])
         AND subject_type  = 'developer'
         AND type IN ('recognition', 'suggestion')
       ORDER BY subject_id, period_date DESC,
                CASE confidence WHEN 'high' THEN 0 WHEN 'medium' THEN 1 ELSE 2 END,
                created_at ASC`,
      [workspaceId, periodDates],
    );
    return rows;
  }

  /**
   * Leave entries overlapping any date in `periodDates` for any active
   * developer — used by the service to suppress inactivity framing for
   * members on leave (PRD §5.5, via shared/utils/schedule.ts isMemberOnLeave).
   *
   * @example
   * const rows = await repo.findLeaveForDate(wsId, ['2026-06-13']);
   */
  async findLeaveForDate(
    workspaceId: WorkspaceId,
    periodDates: string[],
    client: DatabaseClient = this.db,
  ): Promise<Array<{ membership_id: MembershipId; start_date: string; end_date: string }>> {
    const { rows } = await client.query<{ membership_id: MembershipId; start_date: string; end_date: string }>(
      `SELECT membership_id, start_date::text, end_date::text
       FROM leave_entries
       WHERE workspace_id = $1::uuid
         AND start_date  <= (SELECT MAX(d) FROM unnest($2::date[]) d)
         AND end_date    >= (SELECT MIN(d) FROM unnest($2::date[]) d)`,
      [workspaceId, periodDates],
    );
    return rows;
  }

  /**
   * Returns true if the workspace had ANY team activity on `isoDate` —
   * any developer with a non-zero commit/PR/review/comment count in
   * `dev_daily_aggregates` for that date. Used by {@link resolveReportCoverage}
   * (PRD §5.5) to decide skip vs. generate vs. hold for weekends/holidays.
   *
   * @example
   * const active = await repo.hasActivityOnDate(wsId, '2026-06-13');
   */
  async hasActivityOnDate(
    workspaceId: WorkspaceId,
    isoDate:     string,
    client: DatabaseClient = this.db,
  ): Promise<boolean> {
    const { rows } = await client.query<{ active: boolean }>(
      `SELECT EXISTS (
         SELECT 1 FROM dev_daily_aggregates
         WHERE workspace_id = $1::uuid AND date = $2::date
           AND (total_commits > 0 OR prs_opened > 0 OR prs_merged > 0
                OR reviews_submitted > 0 OR comments_made > 0)
       ) AS active`,
      [workspaceId, isoDate],
    );
    return rows[0]?.active ?? false;
  }
}

// ---------------------------------------------------------------------------
// Source-data row shapes
// ---------------------------------------------------------------------------

export interface MemberDailyDataRow {
  membership_id:     MembershipId;
  full_name:         string;
  total_commits:     number;
  lines_added:       number;
  lines_removed:     number;
  files_touched:     number;
  projects_touched:  number;
  prs_opened:        number;
  prs_merged:        number;
  reviews_submitted: number;
  first_commit_at:   Date | null;
  last_commit_at:    Date | null;
  score:             number | null;
  consistency:          number | null;
  depth:                number | null;
  message_quality:      number | null;
  review_participation: number | null;
  spread:               number | null;
}

export interface ProjectSummaryRow {
  project_id:                string;
  name:                      string;
  total_commits:             number;
  total_lines_changed:       number;
  active_contributors:       number;
  prs_opened:                number;
  prs_merged:                number;
  avg_pr_cycle_time_seconds: number | null;
  oldest_open_pr_age_days:   number | null;
}

/**
 * Unified shape for the risk_flags section — a UNION of AI-generated
 * `insights` rows and rule-based `anomalies` rows (Module 8, PRD §8.5).
 * Rows sourced from `anomalies` always have `type: 'anomaly'`,
 * `confidence: 'high'`, and `is_aggregate_only: false` (see
 * {@link ReportsRepository.findRiskFlags}). `detail`/`anomaly_type` are
 * NULL for insights-sourced rows and populated for anomalies-sourced rows
 * — the service uses them to build a richer body for Module 8.4 project
 * anomaly types (project_inactivity / project_concentration_risk /
 * project_contributor_drop) and Module 8.3 PR anomaly types (pr_stale /
 * pr_complex / pr_merged_without_review) instead of the generic
 * SQL-synthesized body. `subject_type='pull_request'` rows never come
 * from `insights` (AI insights have no PR-level subject) — only from
 * `anomalies`.
 */
export interface RiskFlagRow {
  id:                string;
  subject_type:      'developer' | 'project' | 'team' | 'pull_request';
  subject_id:        string;
  type:              'recognition' | 'flag' | 'suggestion' | 'anomaly';
  severity:          'info' | 'warning' | 'critical';
  body:              string;
  confidence:        'high' | 'medium' | 'low';
  is_aggregate_only: boolean;
  period_date:       string;
  /** Populated only for anomalies-sourced rows — the underlying anomalies.detail JSONB. */
  detail:            Record<string, unknown> | null;
  /** Populated only for anomalies-sourced rows — the underlying anomalies.type (e.g. 'project_concentration_risk'), distinct from the generic `type: 'anomaly'` column above. */
  anomaly_type:      string | null;
}
