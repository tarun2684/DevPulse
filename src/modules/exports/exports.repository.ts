/**
 * exports.repository.ts — DB access layer for Module 13.2 export_jobs table.
 *
 * All queries use raw SQL loaded from sql/exports/ (Rules §5.1.1).
 * No business logic — only row ↔ domain type mapping (Rules §7.8).
 */

import { readFileSync }          from 'node:fs';
import { fileURLToPath }         from 'node:url';
import { dirname, join }         from 'node:path';
import type { DatabaseClient }   from '../../shared/db/types.js';
import type { WorkspaceId, UserId } from '../../shared/types/branded.js';
import type { ExportKind, ExportStatus, ExportScope } from './exports.schemas.js';

// ── SQL loader ────────────────────────────────────────────────────────────────

const __dir = dirname(fileURLToPath(import.meta.url));
const sqlDir = join(__dir, '../../../sql/exports');

function sql(name: string): string {
  return readFileSync(join(sqlDir, `${name}.sql`), 'utf8');
}

const Q = {
  insert:          sql('insert_export_job'),
  selectById:      sql('select_export_job_by_id'),
  selectList:      sql('select_export_jobs_list'),
  markRunning:     sql('update_export_job_running'),
  markReady:       sql('update_export_job_ready'),
  markFailed:      sql('update_export_job_failed'),
  markExpired:     sql('update_export_job_expired'),
  selectForCleanup: sql('select_export_jobs_for_cleanup'),
};

// ── Row types ─────────────────────────────────────────────────────────────────

export interface ExportJobRow {
  id:                    string;
  workspace_id:          string;
  requested_by_user_id:  string | null;
  kind:                  ExportKind;
  scope:                 ExportScope;
  status:                ExportStatus;
  artifact_url:          string | null;
  artifact_size_bytes:   string | null;   // BIGINT comes as string from pg driver
  error:                 string | null;
  expires_at:            Date;
  created_at:            Date;
  completed_at:          Date | null;
}

export interface ExportJobCleanupRow {
  id:           string;
  workspace_id: string;
  artifact_url: string | null;
  status:       ExportStatus;
}

export type ExportJobId = string & { readonly __brand: 'ExportJobId' };

// ── Repository ────────────────────────────────────────────────────────────────

export class ExportsRepository {
  constructor(private readonly db: DatabaseClient) {}

  async insert(params: {
    workspaceId:         WorkspaceId;
    requestedByUserId:   UserId;
    kind:                ExportKind;
    scope:               ExportScope;
    expiresAt:           Date;
  }, client?: DatabaseClient): Promise<ExportJobRow> {
    const db = client ?? this.db;
    const { rows } = await db.query<ExportJobRow>(Q.insert, [
      params.workspaceId,
      params.requestedByUserId,
      params.kind,
      JSON.stringify(params.scope),
      params.expiresAt.toISOString(),
    ]);
    const row = rows[0];
    if (!row) throw new Error('insert_export_job returned no row');
    return row;
  }

  async findById(
    id:          ExportJobId,
    workspaceId: WorkspaceId,
    client?:     DatabaseClient,
  ): Promise<ExportJobRow | null> {
    const db = client ?? this.db;
    const { rows } = await db.query<ExportJobRow>(Q.selectById, [id, workspaceId]);
    return rows[0] ?? null;
  }

  async listForWorkspace(params: {
    workspaceId:       WorkspaceId;
    /** Non-null = restrict to this user's own exports (non-admin). */
    requesterFilter:   UserId | null;
    kindFilter:        ExportKind | null;
    statusFilter:      ExportStatus | null;
    cursorCreatedAt:   Date | null;
    cursorId:          ExportJobId | null;
    pageSize:          number;
  }, client?: DatabaseClient): Promise<ExportJobRow[]> {
    const db = client ?? this.db;
    const { rows } = await db.query<ExportJobRow>(Q.selectList, [
      params.workspaceId,
      params.requesterFilter,
      params.kindFilter,
      params.statusFilter,
      params.cursorCreatedAt?.toISOString() ?? null,
      params.cursorId ?? null,
      params.pageSize,
    ]);
    return rows;
  }

  async markRunning(id: ExportJobId, client?: DatabaseClient): Promise<boolean> {
    const db = client ?? this.db;
    const { rows } = await db.query<{ id: string }>(Q.markRunning, [id]);
    return (rows.length ?? 0) > 0;
  }

  async markReady(params: {
    id:                 ExportJobId;
    artifactUrl:        string;
    artifactSizeBytes:  number;
    completedAt:        Date;
  }, client?: DatabaseClient): Promise<ExportJobRow | null> {
    const db = client ?? this.db;
    const { rows } = await db.query<ExportJobRow>(Q.markReady, [
      params.id,
      params.artifactUrl,
      params.artifactSizeBytes,
      params.completedAt.toISOString(),
    ]);
    return rows[0] ?? null;
  }

  async markFailed(params: {
    id:          ExportJobId;
    error:       string;
    completedAt: Date;
  }, client?: DatabaseClient): Promise<ExportJobRow | null> {
    const db = client ?? this.db;
    const { rows } = await db.query<ExportJobRow>(Q.markFailed, [
      params.id,
      params.error,
      params.completedAt.toISOString(),
    ]);
    return rows[0] ?? null;
  }

  async markExpired(id: ExportJobId, client?: DatabaseClient): Promise<boolean> {
    const db = client ?? this.db;
    const { rows } = await db.query<{ id: string }>(Q.markExpired, [id]);
    return (rows.length ?? 0) > 0;
  }

  /** Returns up to 500 jobs whose artifacts have expired (for cleanup worker). */
  async findExpiredForCleanup(now: Date, client?: DatabaseClient): Promise<ExportJobCleanupRow[]> {
    const db = client ?? this.db;
    const { rows } = await db.query<ExportJobCleanupRow>(Q.selectForCleanup, [
      now.toISOString(),
    ]);
    return rows;
  }
}
