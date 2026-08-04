/**
 * exports.service.ts — Module 13.2 Export Options orchestration.
 *
 * Three public methods:
 *   requestExport  — validate plan/role, insert export_jobs row, enqueue BullMQ
 *                    job, write audit log in same transaction.
 *   getExportJob   — fetch job, generate signed URL if ready+not expired.
 *   listExports    — cursor-paginated list; admin sees all workspace exports,
 *                    manager sees own exports only.
 *
 * Plan gating per kind (Rules §8.4.8):
 *   report_pdf            → 'pdfExport' capability (Growth only)
 *   metrics_csv           → 'dailyReports' (Starter + Growth)
 *   developer_summary_csv → 'dailyReports' (Starter + Growth)
 *   project_summary_csv   → no capability gate (all plans)
 *   anomaly_log_csv       → anomalyDetection !== 'none' (Starter + Growth)
 *   audit_log_csv         → no capability gate; admin-only (RBAC in controller)
 *   workspace_full        → no capability gate; admin-only (RBAC in controller)
 *
 * Consent: individual-data consent projection is applied inside workers, not
 * here (service is called synchronously at request time; workers run async).
 *
 * Audit: 'export.requested' written in the same transaction as INSERT into
 * export_jobs (Rules §4.7.1, §13.8).
 */

import type { Queue }                from 'bullmq';
import { AppError }                  from '../../shared/errors/codes.js';
import type { DatabaseTransaction }  from '../../shared/db/types.js';
import type { WorkspaceId, UserId }  from '../../shared/types/branded.js';
import type { PlanResolver }         from '../../shared/billing/plan-limits.js';
import { getCapabilities }           from '../billing/plans.js';
import type { AuditRepository }      from '../audit/audit.repository.js';
import { AuditActionType }           from '../audit/types.js';
import type { ObjectStorageAdapter } from './object-storage.interface.js';
import type { ExportsRepository, ExportJobRow, ExportJobId } from './exports.repository.js';
import type {
  ExportKind,
  ExportStatus,
  ExportScope,
  ExportJobDetail,
  ExportJobSummary,
  ExportsListQuery,
  ExportsListResponse,
  CreateExportResponse,
} from './exports.schemas.js';

// ── Constants ─────────────────────────────────────────────────────────────────

/** Artifact signed URL TTL: 1 hour. */
const SIGNED_URL_TTL_SECONDS = 3600;

/** Artifact retention: 7 days. */
const ARTIFACT_RETENTION_DAYS = 7;

// ── Types ─────────────────────────────────────────────────────────────────────

export interface ExportJobData {
  exportJobId:  string;
  workspaceId:  string;
  kind:         ExportKind;
  scope:        ExportScope;
  requestedBy:  string;
}

export interface ExportsServiceDeps {
  exportsRepo:     ExportsRepository;
  auditRepo:       AuditRepository;
  objectStorage:   ObjectStorageAdapter;
  planResolver:    PlanResolver;
  withTransaction: DatabaseTransaction;
  exportsQueue:    Queue<ExportJobData>;
  logger: {
    info:  (m: string, ctx?: object) => void;
    warn:  (m: string, ctx?: object) => void;
    error: (m: string, ctx?: object) => void;
  };
}

// ── Plan gating logic ─────────────────────────────────────────────────────────

async function assertPlanCapability(
  planResolver: PlanResolver,
  workspaceId:  WorkspaceId,
  kind:         ExportKind,
): Promise<void> {
  const plan = await planResolver.resolvePlan(workspaceId);
  const caps = getCapabilities(plan);

  let permitted = true;
  let requiredCapability: string | undefined;

  switch (kind) {
    case 'report_pdf':
      permitted = caps.pdfExport;
      requiredCapability = 'pdfExport';
      break;
    case 'metrics_csv':
    case 'developer_summary_csv':
      permitted = caps.dailyReports;
      requiredCapability = 'dailyReports';
      break;
    case 'anomaly_log_csv':
      permitted = caps.anomalyDetection !== 'none';
      requiredCapability = 'anomalyDetection';
      break;
    // project_summary_csv, audit_log_csv, workspace_full: no plan gate
    default:
      permitted = true;
  }

  if (!permitted) {
    throw new AppError('EXPORT_KIND_NOT_PERMITTED', {
      requiredCapability,
      currentPlan: plan,
      upgradeTo:   plan === 'free' ? 'starter' : 'growth',
    });
  }
}

// ── Cursor helpers ────────────────────────────────────────────────────────────

interface ExportCursor {
  createdAt: string;
  id:        string;
}

function encodeCursor(row: ExportJobRow): string {
  const payload: ExportCursor = { createdAt: row.created_at.toISOString(), id: row.id };
  return Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
}

function decodeCursor(cursor: string): ExportCursor | null {
  try {
    const parsed = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as Partial<ExportCursor>;
    if (!parsed.createdAt || !parsed.id) return null;
    return { createdAt: parsed.createdAt, id: parsed.id };
  } catch {
    return null;
  }
}

// ── Row → response mappers ────────────────────────────────────────────────────

function toSummary(row: ExportJobRow): ExportJobSummary {
  return {
    id:                row.id,
    workspaceId:       row.workspace_id,
    kind:              row.kind,
    status:            row.status,
    error:             row.error,
    artifactSizeBytes: row.artifact_size_bytes != null ? Number(row.artifact_size_bytes) : null,
    expiresAt:         row.expires_at.toISOString(),
    completedAt:       row.completed_at?.toISOString() ?? null,
    createdAt:         row.created_at.toISOString(),
  };
}

function toDetail(row: ExportJobRow, downloadUrl: string | null): ExportJobDetail {
  return {
    ...toSummary(row),
    requestedByUserId: row.requested_by_user_id,
    scope:             row.scope as Record<string, unknown>,
    downloadUrl,
  };
}

// ── Service ───────────────────────────────────────────────────────────────────

export class ExportsService {
  constructor(private readonly deps: ExportsServiceDeps) {}

  /**
   * Validates plan capability, inserts the export_jobs row, writes
   * 'export.requested' audit, and enqueues the BullMQ worker job.
   * All DB writes are in a single transaction (Rules §4.7.1).
   */
  async requestExport(
    workspaceId: WorkspaceId,
    actorUserId: UserId,
    scope:       ExportScope,
  ): Promise<CreateExportResponse> {
    const kind = scope.kind;

    await assertPlanCapability(this.deps.planResolver, workspaceId, kind);

    const expiresAt = new Date();
    expiresAt.setDate(expiresAt.getDate() + ARTIFACT_RETENTION_DAYS);

    const row = await this.deps.withTransaction(async (tx) => {
      const inserted = await this.deps.exportsRepo.insert({
        workspaceId,
        requestedByUserId: actorUserId,
        kind,
        scope,
        expiresAt,
      }, tx);

      // Audit metadata must not contain PII beyond UUIDs (Rules §11.6.1).
      const auditMetadata: Record<string, unknown> = { kind };
      if ('reportId' in scope) {
        auditMetadata['reportId'] = scope.reportId;
      } else if ('fromDate' in scope) {
        auditMetadata['fromDate'] = scope.fromDate;
        auditMetadata['toDate']   = scope.toDate;
        if ('projectId' in scope && scope.projectId) {
          auditMetadata['projectId'] = scope.projectId;
        }
      }

      await this.deps.auditRepo.insert({
        workspaceId,
        actorUserId,
        actionType:  AuditActionType.EXPORT_REQUESTED,
        targetType:  'export_job',
        targetId:    inserted.id,
        priorState:  null,
        newState:    null,
        metadata:    auditMetadata,
      }, tx);

      return inserted;
    });

    // Enqueue AFTER transaction commits (Rules §5.4.3 — no external I/O inside tx).
    await this.deps.exportsQueue.add(
      `export.${kind}`,
      {
        exportJobId:  row.id,
        workspaceId:  row.workspace_id,
        kind:         row.kind,
        scope:        row.scope,
        requestedBy:  actorUserId,
      },
      {
        jobId:    `export:${row.id}`,
        attempts: 3,
        backoff:  { type: 'exponential', delay: 5000 },
      },
    );

    this.deps.logger.info('export.requested', { exportJobId: row.id, kind, workspaceId });

    return { exportJobId: row.id };
  }

  /**
   * Fetches an export job. Generates a fresh signed download URL when the
   * job is ready and not yet expired. Returns 404 if not found.
   * Returns 410 if status = 'expired' (artifact gone).
   *
   * RBAC: admin sees any job in the workspace; manager sees own only.
   * workspaceId scoping is done at the SQL level.
   */
  async getExportJob(
    workspaceId: WorkspaceId,
    exportJobId: ExportJobId,
    viewerUserId: UserId,
    viewerRole:   'admin' | 'manager',
  ): Promise<ExportJobDetail> {
    const row = await this.deps.exportsRepo.findById(exportJobId, workspaceId);
    if (!row) {
      throw new AppError('EXPORT_JOB_NOT_FOUND', {});
    }

    // Non-admin managers see only their own exports.
    if (viewerRole !== 'admin' && row.requested_by_user_id !== viewerUserId) {
      throw new AppError('EXPORT_JOB_NOT_FOUND', {});
    }

    if (row.status === 'expired') {
      throw new AppError('EXPORT_JOB_EXPIRED', { exportJobId });
    }

    let downloadUrl: string | null = null;
    if (row.status === 'ready' && row.artifact_url && row.expires_at > new Date()) {
      try {
        downloadUrl = await this.deps.objectStorage.getSignedUrl({
          key:              row.artifact_url,
          expiresInSeconds: SIGNED_URL_TTL_SECONDS,
        });
      } catch (err) {
        // Signed URL generation failure is non-fatal — return job without URL.
        this.deps.logger.warn('export.signed_url_failed', {
          exportJobId,
          error: String(err),
        });
      }
    }

    return toDetail(row, downloadUrl);
  }

  /**
   * Paginated list of export jobs for a workspace.
   * Admin: sees all jobs. Manager: sees own jobs only.
   */
  async listExports(
    workspaceId:  WorkspaceId,
    query:        ExportsListQuery,
    viewerUserId: UserId,
    viewerRole:   'admin' | 'manager',
  ): Promise<ExportsListResponse> {
    const cursor = query.cursor ? decodeCursor(query.cursor) : null;
    if (query.cursor && !cursor) {
      throw new AppError('VALIDATION_ERROR', { field: 'cursor' });
    }

    const pageSize = query.page_size + 1; // fetch one extra to detect next page
    const requesterFilter: UserId | null = viewerRole === 'admin' ? null : viewerUserId;

    const rows = await this.deps.exportsRepo.listForWorkspace({
      workspaceId,
      requesterFilter,
      kindFilter:      query.kind ?? null,
      statusFilter:    query.status ?? null,
      cursorCreatedAt: cursor ? new Date(cursor.createdAt) : null,
      cursorId:        cursor ? (cursor.id as ExportJobId) : null,
      pageSize,
    });

    const hasMore = rows.length === pageSize;
    const items   = hasMore ? rows.slice(0, -1) : rows;
    const last    = items.at(-1);

    return {
      workspaceId,
      items:      items.map(toSummary),
      nextCursor: hasMore && last ? encodeCursor(last) : null,
    };
  }
}
