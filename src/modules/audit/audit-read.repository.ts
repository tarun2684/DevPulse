/**
 * audit-read.repository.ts — Read-side repository for Module 11.8 Audit Log.
 *
 * Separated from audit.repository.ts (write-side) because:
 *   - The write repo is injected into every service that needs to record audit
 *     events, and it must stay minimal and dependency-free.
 *   - The read repo is used only by AuditService (admin-facing) and can
 *     carry more query complexity.
 *
 * Rules:
 *   §5.1.1 — all SQL lives in .sql files, none inline here.
 *   §5.2.6 — columns explicitly listed in SQL files.
 *   §7.8   — repositories map SQL rows → domain types; no business logic.
 */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join, dirname }  from 'node:path';
import type { DatabaseClient } from '../../shared/db/types.js';
import type { WorkspaceId }    from '../../shared/types/branded.js';
import type { AuditLogRow, AuditCursor } from './types.js';

// ── SQL file loader ───────────────────────────────────────────────────────────

const SQL_DIR = join(dirname(fileURLToPath(import.meta.url)), '../../../sql/audit');

function sql(filename: string): string {
  return readFileSync(join(SQL_DIR, filename), 'utf8');
}

const SELECT_PAGE      = sql('select_audit_log_page.sql');
const SELECT_SUMMARY   = sql('select_audit_log_summary.sql');
const DELETE_RETENTION = sql('delete_audit_log_hard_deleted_workspaces.sql');

// ── Types ─────────────────────────────────────────────────────────────────────

export interface AuditLogPageParams {
  workspaceId:    WorkspaceId;
  actorUserId:    string | null;
  /** The raw actionType string from the request (may end with '%' for prefix). */
  actionType:     string | null;
  fromTs:         Date | null;
  toTs:           Date | null;
  targetRef:      string | null;
  cursor:         AuditCursor | null;
  pageSize:       number;
}

export interface AuditSummaryRow {
  section:       string;
  actor_user_id: string | null;
  actor_name:    string | null;
  action_type:   string | null;
  event_day:     Date | null;
  cnt:           bigint;
  rank:          number | null;
}

// ── Repository ────────────────────────────────────────────────────────────────

export class AuditReadRepository {
  constructor(private readonly db: DatabaseClient) {}

  /**
   * Fetches one page of audit log entries.
   *
   * @example
   * const rows = await repo.listPage({
   *   workspaceId: 'ws-uuid' as WorkspaceId,
   *   actorUserId: null,
   *   actionType: 'consent.%',
   *   fromTs: new Date('2026-06-01'),
   *   toTs: null,
   *   targetRef: null,
   *   cursor: null,
   *   pageSize: 50,
   * });
   */
  async listPage(params: AuditLogPageParams): Promise<AuditLogRow[]> {
    const isExact = params.actionType !== null
      ? !params.actionType.endsWith('%')
      : true;   // value unused when actionType is null

    const result = await this.db.query<AuditLogRow>(SELECT_PAGE, [
      params.workspaceId,
      params.actorUserId,
      params.actionType,
      isExact,
      params.fromTs,
      params.toTs,
      params.targetRef,
      params.cursor?.createdAt ?? null,
      params.cursor?.id        ?? null,
      params.pageSize,
    ]);
    return result.rows;
  }

  /**
   * Returns the raw multi-section summary rows.
   * The service layer is responsible for splitting on the `section` column.
   */
  async summary(
    workspaceId: WorkspaceId,
    fromTs: Date | null,
    toTs:   Date | null,
  ): Promise<AuditSummaryRow[]> {
    const result = await this.db.query<AuditSummaryRow>(SELECT_SUMMARY, [
      workspaceId,
      fromTs,
      toTs,
    ]);
    return result.rows;
  }

  /**
   * Deletes a batch of audit_log rows for workspaces that were hard-deleted
   * more than 12 months ago.  Returns the number of rows deleted.
   * Called by the retention worker in a loop until the result is 0.
   *
   * @param batchSize  Maximum rows to delete in one call (default 5000).
   */
  async deleteRetentionBatch(batchSize = 5000): Promise<number> {
    const result = await this.db.query(DELETE_RETENTION, [batchSize]);
    return result.rowCount ?? 0;
  }
}
