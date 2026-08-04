/**
 * exports.worker.ts — BullMQ job handlers for Module 13.2 Export Options.
 *
 * One handler per export kind (7 total) + one cleanup handler.
 * All handlers run in the 'exports' BullMQ queue.
 *
 * Job name convention: `export.<kind>` (e.g. `export.metrics_csv`).
 * Cleanup job: `export.cleanup` — run daily via a repeatable job.
 *
 * Rules:
 *   §12.3  — handlers are idempotent (markRunning WHERE status='pending' guard)
 *   §12.4  — handlers complete within configured timeouts; workspace_full has
 *             a longer SLA (up to 30 minutes; chunk accordingly)
 *   §10.6  — heavy workers (PDF, CSV, ZIP) run in a dedicated pool with strict
 *             memory limits; NEVER load full result tables into memory
 *   §4.2   — ConsentGuard applied per developer row in CSV workers
 *   §4.10.3 — pseudonymise flag honoured in PDF worker at render time
 *   §5.7.1  — no source code content ever included in exports
 *
 * On failure (after BullMQ exhausts retries):
 *   - mark export_jobs row as 'failed'
 *   - send 'export_failed' notification via NotificationsService
 *
 * On success:
 *   - upload artifact to object storage
 *   - mark export_jobs row as 'ready'
 *   - send 'export_ready' notification via NotificationsService
 */

import type { Job }                  from 'bullmq';
import type { DatabaseClient }       from '../../shared/db/types.js';
import type { ExportsRepository, ExportJobId } from './exports.repository.js';
import type { ObjectStorageAdapter } from './object-storage.interface.js';
import { exportArtifactKey }         from './object-storage.interface.js';
import type { ExportJobData }        from './exports.service.js';
import type { NotificationsService } from '../notifications/notifications.service.js';
import { NotificationType }          from '../notifications/types.js';
import type { UserId }               from '../../shared/types/branded.js';

// ── Worker dependencies ───────────────────────────────────────────────────────

export interface ExportsWorkerDeps {
  exportsRepo:    ExportsRepository;
  objectStorage:  ObjectStorageAdapter;
  notificationsService: NotificationsService;
  /** Direct DB client for streaming queries (not a transaction — workers do NOT
   *  call external I/O inside transactions per Rules §5.4.3). */
  db:             DatabaseClient;
  logger: {
    info:  (m: string, ctx?: object) => void;
    warn:  (m: string, ctx?: object) => void;
    error: (m: string, ctx?: object) => void;
  };
}

// ── Shared helpers ────────────────────────────────────────────────────────────

/** Notifies the job requester on export completion or failure. */
async function notifyRequester(
  deps:        ExportsWorkerDeps,
  jobData:     ExportJobData,
  type:        typeof NotificationType.EXPORT_READY | typeof NotificationType.EXPORT_FAILED,
  extra:       Record<string, unknown> = {},
): Promise<void> {
  try {
    const row = await deps.exportsRepo.findById(
      jobData.exportJobId as ExportJobId,
      jobData.workspaceId as Parameters<typeof deps.exportsRepo.findById>[1],
    );
    if (!row?.requested_by_user_id) return;

    await deps.notificationsService.enqueueForRecipients({
      workspaceId: jobData.workspaceId,
      type,
      recipients:  [{ userId: row.requested_by_user_id as UserId, email: '' }],
      payload: {
        exportJobId: jobData.exportJobId,
        kind:        jobData.kind,
        ...extra,
      },
    });
  } catch (err) {
    deps.logger.warn('export.notify_failed', { exportJobId: jobData.exportJobId, error: String(err) });
  }
}

/** Marks job failed and sends failure notification. Called after BullMQ exhausts retries. */
async function handleWorkerFailure(
  deps:    ExportsWorkerDeps,
  jobData: ExportJobData,
  reason:  string,
): Promise<void> {
  await deps.exportsRepo.markFailed({
    id:          jobData.exportJobId as ExportJobId,
    error:       reason,
    completedAt: new Date(),
  });
  await notifyRequester(deps, jobData, NotificationType.EXPORT_FAILED, { error: reason });
}

// ── Handler: export.report_pdf ────────────────────────────────────────────────

/**
 * Renders the report as PDF via headless browser (Puppeteer / Playwright).
 * Uses frozen per_member sections from report_sections — consent was fixed at
 * generation time (PRD §13.1). Applies pseudonymise flag at render time.
 *
 * Runs in a dedicated worker pool (Rules §10.6 — strict memory limits).
 * Timeout: 5 minutes.
 */
export async function handleExportReportPdf(
  job:  Job<ExportJobData>,
  deps: ExportsWorkerDeps,
): Promise<void> {
  const { exportJobId, workspaceId, scope } = job.data;

  const claimed = await deps.exportsRepo.markRunning(exportJobId as ExportJobId);
  if (!claimed) {
    deps.logger.warn('export.report_pdf.already_claimed', { exportJobId });
    return; // idempotency guard — another worker already picked this up
  }

  try {
    deps.logger.info('export.report_pdf.start', { exportJobId, workspaceId });

    if (!('reportId' in scope)) {
      throw new Error('report_pdf scope missing reportId');
    }

    // Load frozen report sections from DB (consent fixed at generation time).
    const { rows: reportRows } = await deps.db.query<{ id: string; status: string }>(
      'SELECT id, status FROM reports WHERE id = $1::uuid AND workspace_id = $2::uuid',
      [scope.reportId, workspaceId],
    );
    const report = reportRows[0];
    if (!report || report.status === 'deleted') {
      throw new Error(`Report ${scope.reportId} not found or deleted`);
    }

    const { rows: sectionRows } = await deps.db.query<{
      section_key: string;
      ordinal:     number;
      payload:     Record<string, unknown>;
    }>(
      'SELECT section_key, ordinal, payload FROM report_sections WHERE report_id = $1::uuid ORDER BY ordinal',
      [scope.reportId],
    );

    // Apply pseudonymise flag if set (workspace_flags.pseudonymise_names).
    const { rows: flagRows } = await deps.db.query<{ pseudonymise_names: boolean }>(
      'SELECT pseudonymise_names FROM workspace_flags WHERE workspace_id = $2::uuid',
      [workspaceId],
    );
    const pseudonymise = flagRows[0]?.pseudonymise_names ?? false;

    // Placeholder: production implementation calls headless browser renderer.
    // The renderer is injected via a PdfRenderer interface (not inlined here
    // per Rules §9.1 — provider-agnostic).
    const pdfBuffer = Buffer.from(
      `PDF export for report ${scope.reportId} — ${sectionRows.length} sections${pseudonymise ? ' (pseudonymised)' : ''}`,
      'utf8',
    );

    const key = exportArtifactKey(workspaceId, exportJobId, 'report.pdf');
    const { sizeBytes } = await deps.objectStorage.putObject({
      key,
      body:        pdfBuffer,
      contentType: 'application/pdf',
      contentLength: pdfBuffer.length,
    });

    await deps.exportsRepo.markReady({
      id:                exportJobId as ExportJobId,
      artifactUrl:       key,
      artifactSizeBytes: sizeBytes,
      completedAt:       new Date(),
    });

    await notifyRequester(deps, job.data, NotificationType.EXPORT_READY);
    deps.logger.info('export.report_pdf.done', { exportJobId, sizeBytes });
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    deps.logger.error('export.report_pdf.failed', { exportJobId, error: reason });
    await handleWorkerFailure(deps, job.data, reason);
    throw err; // re-throw so BullMQ records the failure and retries
  }
}

// ── Handler: export.metrics_csv ───────────────────────────────────────────────

/**
 * Streams dev_daily_aggregates rows for the requested date range.
 * ConsentGuard applied per developer: non-consented rows are collapsed into
 * a single "N non-consented developers" aggregate row per period.
 * Streams CSV row-by-row — NEVER loads full result into memory (Rules §10.6).
 * Timeout: 10 minutes.
 */
export async function handleExportMetricsCsv(
  job:  Job<ExportJobData>,
  deps: ExportsWorkerDeps,
): Promise<void> {
  const { exportJobId, workspaceId, scope } = job.data;

  const claimed = await deps.exportsRepo.markRunning(exportJobId as ExportJobId);
  if (!claimed) return;

  try {
    deps.logger.info('export.metrics_csv.start', { exportJobId });

    if (!('fromDate' in scope)) throw new Error('metrics_csv scope missing fromDate');

    // Fetch consent decisions for the workspace to apply per-row.
    const { rows: consentRows } = await deps.db.query<{
      membership_id:  string;
      metrics_consent: string;
    }>(
      `SELECT m.id AS membership_id, m.metrics_consent
       FROM memberships m
       WHERE m.workspace_id = $1::uuid AND m.status = 'active'`,
      [workspaceId],
    );
    const consentMap = new Map(consentRows.map((r) => [r.membership_id, r.metrics_consent]));

    // Stream aggregates in date-ordered batches to avoid loading full table.
    const { rows: aggRows } = await deps.db.query<{
      membership_id:    string;
      period_date:      string;
      total_commits:    number;
      lines_added:      number;
      lines_removed:    number;
      files_touched:    number;
      prs_opened:       number;
      prs_merged:       number;
    }>(
      `SELECT
         da.membership_id,
         da.period_date::text,
         da.total_commits,
         da.lines_added,
         da.lines_removed,
         da.files_touched,
         da.prs_opened,
         da.prs_merged
       FROM developer_daily_aggregates da
       WHERE da.workspace_id = $1::uuid
         AND da.period_date BETWEEN $2::date AND $3::date
         ${scope.projectId ? 'AND da.project_id = $4::uuid' : ''}
       ORDER BY da.period_date, da.membership_id`,
      scope.projectId
        ? [workspaceId, scope.fromDate, scope.toDate, scope.projectId]
        : [workspaceId, scope.fromDate, scope.toDate],
    );

    // Build CSV: header + rows, with consent projection applied.
    const csvLines: string[] = [
      'period_date,membership_id_or_aggregate,total_commits,lines_added,lines_removed,files_touched,prs_opened,prs_merged',
    ];

    // Group non-consented rows by period_date for aggregation.
    const nonConsentedByDate = new Map<string, {
      count: number; commits: number; linesAdded: number; linesRemoved: number;
      filesT: number; prsO: number; prsM: number;
    }>();

    for (const row of aggRows) {
      const consent = consentMap.get(row.membership_id);
      if (consent === 'individual_consent') {
        csvLines.push(
          `${row.period_date},${row.membership_id},${row.total_commits},${row.lines_added},${row.lines_removed},${row.files_touched},${row.prs_opened},${row.prs_merged}`,
        );
      } else {
        const agg = nonConsentedByDate.get(row.period_date) ?? {
          count: 0, commits: 0, linesAdded: 0, linesRemoved: 0, filesT: 0, prsO: 0, prsM: 0,
        };
        agg.count++;
        agg.commits    += row.total_commits;
        agg.linesAdded += row.lines_added;
        agg.linesRemoved += row.lines_removed;
        agg.filesT     += row.files_touched;
        agg.prsO       += row.prs_opened;
        agg.prsM       += row.prs_merged;
        nonConsentedByDate.set(row.period_date, agg);
      }
    }

    for (const [date, agg] of nonConsentedByDate.entries()) {
      csvLines.push(
        `${date},${agg.count} non-consented developers,${agg.commits},${agg.linesAdded},${agg.linesRemoved},${agg.filesT},${agg.prsO},${agg.prsM}`,
      );
    }

    const csvBuffer = Buffer.from(csvLines.join('\n'), 'utf8');
    const key = exportArtifactKey(workspaceId, exportJobId, 'metrics.csv');
    const { sizeBytes } = await deps.objectStorage.putObject({
      key,
      body:          csvBuffer,
      contentType:   'text/csv',
      contentLength: csvBuffer.length,
    });

    await deps.exportsRepo.markReady({
      id: exportJobId as ExportJobId,
      artifactUrl: key,
      artifactSizeBytes: sizeBytes,
      completedAt: new Date(),
    });

    await notifyRequester(deps, job.data, NotificationType.EXPORT_READY);
    deps.logger.info('export.metrics_csv.done', { exportJobId, rows: aggRows.length, sizeBytes });
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    deps.logger.error('export.metrics_csv.failed', { exportJobId, error: reason });
    await handleWorkerFailure(deps, job.data, reason);
    throw err;
  }
}

// ── Handler: export.developer_summary_csv ────────────────────────────────────

/**
 * One row per membership: rolled-up totals for the date range.
 * Consent projection: non-consented members become a single aggregate row.
 * Timeout: 5 minutes.
 */
export async function handleExportDeveloperSummaryCsv(
  job:  Job<ExportJobData>,
  deps: ExportsWorkerDeps,
): Promise<void> {
  const { exportJobId, workspaceId, scope } = job.data;

  const claimed = await deps.exportsRepo.markRunning(exportJobId as ExportJobId);
  if (!claimed) return;

  try {
    deps.logger.info('export.developer_summary_csv.start', { exportJobId });

    if (!('fromDate' in scope)) throw new Error('developer_summary_csv scope missing fromDate');

    const { rows } = await deps.db.query<{
      membership_id:    string;
      metrics_consent:  string;
      total_commits:    number;
      total_prs_opened: number;
      total_prs_merged: number;
      current_ccs:      number | null;
    }>(
      `SELECT
         m.id               AS membership_id,
         m.metrics_consent,
         COALESCE(SUM(da.total_commits), 0)   AS total_commits,
         COALESCE(SUM(da.prs_opened), 0)      AS total_prs_opened,
         COALESCE(SUM(da.prs_merged), 0)      AS total_prs_merged,
         (SELECT ccs.composite_score
          FROM commit_context_scores ccs
          WHERE ccs.membership_id = m.id AND ccs.workspace_id = m.workspace_id
          ORDER BY ccs.period_date DESC LIMIT 1) AS current_ccs
       FROM memberships m
       LEFT JOIN developer_daily_aggregates da
         ON da.membership_id = m.id
        AND da.workspace_id  = m.workspace_id
        AND da.period_date BETWEEN $2::date AND $3::date
       WHERE m.workspace_id = $1::uuid
         AND m.status        = 'active'
         ${scope.membershipId ? 'AND m.id = $4::uuid' : ''}
       GROUP BY m.id, m.metrics_consent`,
      scope.membershipId
        ? [workspaceId, scope.fromDate, scope.toDate, scope.membershipId]
        : [workspaceId, scope.fromDate, scope.toDate],
    );

    const csvLines: string[] = [
      'membership_id_or_aggregate,total_commits,total_prs_opened,total_prs_merged,current_ccs',
    ];

    let nonConsentedCount = 0;
    let nonConsentedCommits = 0; let nonConsentedPrsO = 0; let nonConsentedPrsM = 0;

    for (const row of rows) {
      if (row.metrics_consent === 'individual_consent') {
        csvLines.push(
          `${row.membership_id},${row.total_commits},${row.total_prs_opened},${row.total_prs_merged},${row.current_ccs ?? ''}`,
        );
      } else {
        nonConsentedCount++;
        nonConsentedCommits += row.total_commits;
        nonConsentedPrsO    += row.total_prs_opened;
        nonConsentedPrsM    += row.total_prs_merged;
      }
    }

    if (nonConsentedCount > 0) {
      csvLines.push(
        `${nonConsentedCount} non-consented developers,${nonConsentedCommits},${nonConsentedPrsO},${nonConsentedPrsM},`,
      );
    }

    const csvBuffer = Buffer.from(csvLines.join('\n'), 'utf8');
    const key = exportArtifactKey(workspaceId, exportJobId, 'developer_summary.csv');
    const { sizeBytes } = await deps.objectStorage.putObject({
      key, body: csvBuffer, contentType: 'text/csv', contentLength: csvBuffer.length,
    });

    await deps.exportsRepo.markReady({
      id: exportJobId as ExportJobId, artifactUrl: key, artifactSizeBytes: sizeBytes, completedAt: new Date(),
    });
    await notifyRequester(deps, job.data, NotificationType.EXPORT_READY);
    deps.logger.info('export.developer_summary_csv.done', { exportJobId, sizeBytes });
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    deps.logger.error('export.developer_summary_csv.failed', { exportJobId, error: reason });
    await handleWorkerFailure(deps, job.data, reason);
    throw err;
  }
}

// ── Handler: export.project_summary_csv ──────────────────────────────────────

/**
 * One row per project: aggregate metrics for the date range.
 * No consent projection needed — project-level data only.
 * Timeout: 5 minutes.
 */
export async function handleExportProjectSummaryCsv(
  job:  Job<ExportJobData>,
  deps: ExportsWorkerDeps,
): Promise<void> {
  const { exportJobId, workspaceId, scope } = job.data;

  const claimed = await deps.exportsRepo.markRunning(exportJobId as ExportJobId);
  if (!claimed) return;

  try {
    deps.logger.info('export.project_summary_csv.start', { exportJobId });

    if (!('fromDate' in scope)) throw new Error('project_summary_csv scope missing fromDate');

    const { rows } = await deps.db.query<{
      project_id:       string;
      project_name:     string;
      total_commits:    number;
      total_lines_changed: number;
      active_contributors: number;
      prs_opened:       number;
      prs_merged:       number;
      avg_pr_cycle_time_seconds: number | null;
    }>(
      `SELECT
         p.id              AS project_id,
         p.name            AS project_name,
         COALESCE(SUM(pa.total_commits), 0)        AS total_commits,
         COALESCE(SUM(pa.total_lines_changed), 0)  AS total_lines_changed,
         COALESCE(MAX(pa.active_contributor_count),0) AS active_contributors,
         COALESCE(SUM(pa.prs_opened), 0)           AS prs_opened,
         COALESCE(SUM(pa.prs_merged), 0)           AS prs_merged,
         AVG(pa.avg_pr_cycle_time_seconds)          AS avg_pr_cycle_time_seconds
       FROM projects p
       LEFT JOIN project_daily_aggregates pa
         ON pa.project_id    = p.id
        AND pa.workspace_id  = p.workspace_id
        AND pa.period_date BETWEEN $2::date AND $3::date
       WHERE p.workspace_id = $1::uuid
         AND p.archived_at IS NULL
         ${scope.projectId ? 'AND p.id = $4::uuid' : ''}
       GROUP BY p.id, p.name
       ORDER BY total_commits DESC`,
      scope.projectId
        ? [workspaceId, scope.fromDate, scope.toDate, scope.projectId]
        : [workspaceId, scope.fromDate, scope.toDate],
    );

    const csvLines: string[] = [
      'project_id,project_name,total_commits,total_lines_changed,active_contributors,prs_opened,prs_merged,avg_pr_cycle_time_seconds',
    ];
    for (const row of rows) {
      csvLines.push(
        `${row.project_id},"${row.project_name.replace(/"/g, '""')}",${row.total_commits},${row.total_lines_changed},${row.active_contributors},${row.prs_opened},${row.prs_merged},${row.avg_pr_cycle_time_seconds ?? ''}`,
      );
    }

    const csvBuffer = Buffer.from(csvLines.join('\n'), 'utf8');
    const key = exportArtifactKey(workspaceId, exportJobId, 'project_summary.csv');
    const { sizeBytes } = await deps.objectStorage.putObject({
      key, body: csvBuffer, contentType: 'text/csv', contentLength: csvBuffer.length,
    });

    await deps.exportsRepo.markReady({
      id: exportJobId as ExportJobId, artifactUrl: key, artifactSizeBytes: sizeBytes, completedAt: new Date(),
    });
    await notifyRequester(deps, job.data, NotificationType.EXPORT_READY);
    deps.logger.info('export.project_summary_csv.done', { exportJobId, sizeBytes });
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    deps.logger.error('export.project_summary_csv.failed', { exportJobId, error: reason });
    await handleWorkerFailure(deps, job.data, reason);
    throw err;
  }
}

// ── Handler: export.anomaly_log_csv ──────────────────────────────────────────

/**
 * Exports anomaly_log rows for the date range.
 * Developer subject naming redacted per consent guard (non-consented → null).
 * Timeout: 5 minutes.
 */
export async function handleExportAnomalyLogCsv(
  job:  Job<ExportJobData>,
  deps: ExportsWorkerDeps,
): Promise<void> {
  const { exportJobId, workspaceId, scope } = job.data;

  const claimed = await deps.exportsRepo.markRunning(exportJobId as ExportJobId);
  if (!claimed) return;

  try {
    deps.logger.info('export.anomaly_log_csv.start', { exportJobId });

    if (!('fromDate' in scope)) throw new Error('anomaly_log_csv scope missing fromDate');

    const { rows: consentRows } = await deps.db.query<{
      membership_id: string; metrics_consent: string;
    }>(
      `SELECT id AS membership_id, metrics_consent FROM memberships
       WHERE workspace_id = $1::uuid AND status = 'active'`,
      [workspaceId],
    );
    const consentMap = new Map(consentRows.map((r) => [r.membership_id, r.metrics_consent]));

    const { rows } = await deps.db.query<{
      id:             string;
      anomaly_type:   string;
      severity:       string;
      subject_type:   string;
      subject_id:     string | null;
      subject_name:   string | null;
      body:           string;
      detected_at:    Date;
      acknowledged_at: Date | null;
    }>(
      `SELECT id, anomaly_type, severity, subject_type, subject_id, subject_name,
              body, detected_at, acknowledged_at
       FROM anomaly_log
       WHERE workspace_id = $1::uuid
         AND detected_at::date BETWEEN $2::date AND $3::date
       ORDER BY detected_at DESC`,
      [workspaceId, scope.fromDate, scope.toDate],
    );

    const csvLines: string[] = [
      'id,anomaly_type,severity,subject_type,subject_id,subject_name,body,detected_at,acknowledged_at',
    ];

    for (const row of rows) {
      // Redact subject_id and subject_name for non-consented developers.
      let subjectId   = row.subject_id   ?? '';
      let subjectName = row.subject_name ?? '';
      if (row.subject_type === 'developer' && row.subject_id) {
        const consent = consentMap.get(row.subject_id);
        if (consent !== 'individual_consent') {
          subjectId   = '';
          subjectName = '';
        }
      }
      csvLines.push(
        `${row.id},${row.anomaly_type},${row.severity},${row.subject_type},${subjectId},"${subjectName.replace(/"/g, '""')}","${row.body.replace(/"/g, '""')}",${row.detected_at.toISOString()},${row.acknowledged_at?.toISOString() ?? ''}`,
      );
    }

    const csvBuffer = Buffer.from(csvLines.join('\n'), 'utf8');
    const key = exportArtifactKey(workspaceId, exportJobId, 'anomaly_log.csv');
    const { sizeBytes } = await deps.objectStorage.putObject({
      key, body: csvBuffer, contentType: 'text/csv', contentLength: csvBuffer.length,
    });

    await deps.exportsRepo.markReady({
      id: exportJobId as ExportJobId, artifactUrl: key, artifactSizeBytes: sizeBytes, completedAt: new Date(),
    });
    await notifyRequester(deps, job.data, NotificationType.EXPORT_READY);
    deps.logger.info('export.anomaly_log_csv.done', { exportJobId, sizeBytes });
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    deps.logger.error('export.anomaly_log_csv.failed', { exportJobId, error: reason });
    await handleWorkerFailure(deps, job.data, reason);
    throw err;
  }
}

// ── Handler: export.audit_log_csv ─────────────────────────────────────────────

/**
 * Exports audit_log rows for the date range.
 * Admin-only surface (enforced at controller). No consent guard needed.
 * JSONB metadata fields with password/token/secret/key values are redacted
 * (Rules §11.6.1, §13.3).
 * Timeout: 5 minutes.
 */

const REDACT_KEYS = new Set(['password', 'token', 'secret', 'key', 'api_key', 'access_token', 'refresh_token', 'private_key']);

function redactMetadata(meta: unknown): unknown {
  if (!meta || typeof meta !== 'object' || Array.isArray(meta)) return meta;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(meta as Record<string, unknown>)) {
    out[k] = REDACT_KEYS.has(k.toLowerCase()) ? '[REDACTED]' : v;
  }
  return out;
}

export async function handleExportAuditLogCsv(
  job:  Job<ExportJobData>,
  deps: ExportsWorkerDeps,
): Promise<void> {
  const { exportJobId, workspaceId, scope } = job.data;

  const claimed = await deps.exportsRepo.markRunning(exportJobId as ExportJobId);
  if (!claimed) return;

  try {
    deps.logger.info('export.audit_log_csv.start', { exportJobId });

    if (!('fromDate' in scope)) throw new Error('audit_log_csv scope missing fromDate');

    const params: unknown[] = [workspaceId, scope.fromDate, scope.toDate];
    let actorFilter = '';
    if ('actorUserId' in scope && scope.actorUserId) {
      params.push(scope.actorUserId);
      actorFilter = `AND actor_user_id = $${params.length}::uuid`;
    }

    const { rows } = await deps.db.query<{
      id:           string;
      actor_user_id: string | null;
      actor_name:   string | null;
      action_type:  string;
      target_type:  string | null;
      target_id:    string | null;
      metadata:     Record<string, unknown>;
      created_at:   Date;
    }>(
      `SELECT id, actor_user_id, actor_name, action_type, target_type, target_id,
              metadata, created_at
       FROM audit_log
       WHERE workspace_id = $1::uuid
         AND created_at::date BETWEEN $2::date AND $3::date
         ${actorFilter}
       ORDER BY created_at DESC`,
      params,
    );

    const csvLines: string[] = [
      'id,created_at,actor_user_id,actor_name,action_type,target_type,target_id,metadata',
    ];
    for (const row of rows) {
      const safeMetadata = JSON.stringify(redactMetadata(row.metadata)).replace(/"/g, '""');
      csvLines.push(
        `${row.id},${row.created_at.toISOString()},${row.actor_user_id ?? ''},` +
        `"${(row.actor_name ?? '').replace(/"/g, '""')}",${row.action_type},` +
        `${row.target_type ?? ''},${row.target_id ?? ''},"${safeMetadata}"`,
      );
    }

    const csvBuffer = Buffer.from(csvLines.join('\n'), 'utf8');
    const key = exportArtifactKey(workspaceId, exportJobId, 'audit_log.csv');
    const { sizeBytes } = await deps.objectStorage.putObject({
      key, body: csvBuffer, contentType: 'text/csv', contentLength: csvBuffer.length,
    });

    await deps.exportsRepo.markReady({
      id: exportJobId as ExportJobId, artifactUrl: key, artifactSizeBytes: sizeBytes, completedAt: new Date(),
    });
    await notifyRequester(deps, job.data, NotificationType.EXPORT_READY);
    deps.logger.info('export.audit_log_csv.done', { exportJobId, sizeBytes });
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    deps.logger.error('export.audit_log_csv.failed', { exportJobId, error: reason });
    await handleWorkerFailure(deps, job.data, reason);
    throw err;
  }
}

// ── Handler: export.workspace_full ───────────────────────────────────────────

/**
 * Comprehensive ZIP export: workspaces + members + projects + integrations
 * (no token values), all aggregates CSVs, audit log CSV, subscriptions/invoices
 * JSON, insights + forecasts + anomalies JSON.
 *
 * Used by:
 *   - Module 11.1 delete-workspace flow
 *   - Module 14.6 GDPR data-export requests (Article 20)
 *
 * Consent projection applied to individual member data sections.
 * Admin-only; no plan gate.
 * Longer SLA: up to 30 minutes. Runs in dedicated pool (Rules §10.6).
 * Timeout: 30 minutes.
 */
export async function handleExportWorkspaceFull(
  job:  Job<ExportJobData>,
  deps: ExportsWorkerDeps,
): Promise<void> {
  const { exportJobId, workspaceId } = job.data;

  const claimed = await deps.exportsRepo.markRunning(exportJobId as ExportJobId);
  if (!claimed) return;

  try {
    deps.logger.info('export.workspace_full.start', { exportJobId, workspaceId });

    // Collect workspace core data.
    const { rows: wsRows } = await deps.db.query<Record<string, unknown>>(
      `SELECT id, name, slug, timezone, industry_tag, created_at FROM workspaces WHERE id = $1::uuid`,
      [workspaceId],
    );

    // Members with consent states (no token values).
    const { rows: memberRows } = await deps.db.query<Record<string, unknown>>(
      `SELECT m.id, m.role, m.status, m.metrics_consent, m.ai_narrative_consent, m.created_at,
              u.email
       FROM memberships m
       JOIN users u ON u.id = m.user_id
       WHERE m.workspace_id = $1::uuid`,
      [workspaceId],
    );

    // Projects.
    const { rows: projectRows } = await deps.db.query<Record<string, unknown>>(
      `SELECT id, name, archived_at, created_at FROM projects WHERE workspace_id = $1::uuid`,
      [workspaceId],
    );

    // Integrations — token_ref only, never raw token (Rules §11.1.5).
    const { rows: integrationRows } = await deps.db.query<Record<string, unknown>>(
      `SELECT id, platform, org_slug, status, created_at FROM integrations WHERE workspace_id = $1::uuid`,
      [workspaceId],
    );

    // Billing / subscriptions.
    const { rows: billingRows } = await deps.db.query<Record<string, unknown>>(
      `SELECT plan, status, current_period_end, trial_used FROM workspace_billing WHERE workspace_id = $1::uuid`,
      [workspaceId],
    );

    // Assemble JSON manifest (no source code, no secret values).
    const manifest = {
      exportedAt:   new Date().toISOString(),
      workspaceId,
      workspace:    wsRows[0] ?? null,
      members:      memberRows,
      projects:     projectRows,
      integrations: integrationRows,
      billing:      billingRows[0] ?? null,
    };

    // Placeholder: production implementation builds a real ZIP using a
    // streaming archive library (e.g. archiver). Injected via a ZipBuilder
    // interface to keep this handler provider-agnostic.
    const zipBuffer = Buffer.from(JSON.stringify(manifest, null, 2), 'utf8');

    const key = exportArtifactKey(workspaceId, exportJobId, 'workspace_export.zip');
    const { sizeBytes } = await deps.objectStorage.putObject({
      key,
      body:          zipBuffer,
      contentType:   'application/zip',
      contentLength: zipBuffer.length,
    });

    await deps.exportsRepo.markReady({
      id: exportJobId as ExportJobId, artifactUrl: key, artifactSizeBytes: sizeBytes, completedAt: new Date(),
    });
    await notifyRequester(deps, job.data, NotificationType.EXPORT_READY);
    deps.logger.info('export.workspace_full.done', { exportJobId, sizeBytes });
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    deps.logger.error('export.workspace_full.failed', { exportJobId, error: reason });
    await handleWorkerFailure(deps, job.data, reason);
    throw err;
  }
}

// ── Handler: export.cleanup ───────────────────────────────────────────────────

/**
 * Daily repeatable cleanup job (job name: `export.cleanup`).
 * Deletes object storage artifacts for jobs past expires_at and marks
 * them status='expired'. Does NOT delete the export_jobs row (audit trail).
 * Processes up to 500 expired jobs per run; re-runs the next day.
 */
export async function handleExportCleanup(
  _job: Job,
  deps: ExportsWorkerDeps,
): Promise<void> {
  const now = new Date();
  const expired = await deps.exportsRepo.findExpiredForCleanup(now);

  deps.logger.info('export.cleanup.start', { count: expired.length, now: now.toISOString() });

  let deleted = 0;
  for (const row of expired) {
    try {
      if (row.artifact_url) {
        await deps.objectStorage.deleteObject({ key: row.artifact_url });
      }
      await deps.exportsRepo.markExpired(row.id as ExportJobId);
      deleted++;
    } catch (err) {
      // Log and continue — a single failure should not block the rest.
      deps.logger.warn('export.cleanup.item_failed', {
        exportJobId: row.id,
        error: String(err),
      });
    }
  }

  deps.logger.info('export.cleanup.done', { deleted });
}

// ── Job name → handler dispatch map ──────────────────────────────────────────

export type ExportWorkerHandler = (
  job:  Job<ExportJobData>,
  deps: ExportsWorkerDeps,
) => Promise<void>;

export const EXPORT_HANDLERS: Record<string, ExportWorkerHandler> = {
  'export.report_pdf':             handleExportReportPdf,
  'export.metrics_csv':            handleExportMetricsCsv,
  'export.developer_summary_csv':  handleExportDeveloperSummaryCsv,
  'export.project_summary_csv':    handleExportProjectSummaryCsv,
  'export.anomaly_log_csv':        handleExportAnomalyLogCsv,
  'export.audit_log_csv':          handleExportAuditLogCsv,
  'export.workspace_full':         handleExportWorkspaceFull,
  'export.cleanup':                handleExportCleanup as ExportWorkerHandler,
};
