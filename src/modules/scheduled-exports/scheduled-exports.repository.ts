/**
 * scheduled-exports.repository.ts — Module 13.3 data access layer.
 *
 * Rules:
 * §5.1.1 — all SQL in .sql files; no SQL strings in TypeScript.
 * §7.8   — maps SQL rows → domain types; no business logic.
 * §3.4   — ScheduledExportId is a branded type preventing UUID confusion.
 */

import { readFileSync }               from 'node:fs';
import { fileURLToPath }              from 'node:url';
import { join, dirname }              from 'node:path';
import type { DatabaseClient } from '../../shared/db/types.js';
import type { WorkspaceId, UserId }   from '../../shared/types/branded.js';
import type {
  ScheduledExportKind,
  ScheduledExportFrequency,
  ScheduledExportScope,
} from './scheduled-exports.schemas.js';

// ── SQL loader ────────────────────────────────────────────────────────────────

const __dir = dirname(fileURLToPath(import.meta.url));
const sql   = (file: string) =>
  readFileSync(join(__dir, '../../../sql/scheduled-exports', file), 'utf8');

const INSERT_SCHEDULED_EXPORT          = sql('insert_scheduled_export.sql');
const SELECT_SCHEDULED_EXPORT_BY_ID   = sql('select_scheduled_export_by_id.sql');
const LIST_SCHEDULED_EXPORTS           = sql('list_scheduled_exports.sql');
const UPDATE_SCHEDULED_EXPORT          = sql('update_scheduled_export.sql');
const DELETE_SCHEDULED_EXPORT          = sql('delete_scheduled_export.sql');
const SELECT_DUE_SCHEDULED_EXPORTS     = sql('select_due_scheduled_exports.sql');
const UPDATE_SCHEDULED_EXPORT_RUN_RESULT = sql('update_scheduled_export_run_result.sql');

// ── Branded ID ────────────────────────────────────────────────────────────────

declare const __scheduledExportId: unique symbol;
export type ScheduledExportId = string & { readonly [__scheduledExportId]: true };

// ── Row type ──────────────────────────────────────────────────────────────────

export interface ScheduledExportRow {
  id:                 ScheduledExportId;
  workspace_id:       string;
  created_by_user_id: string | null;
  kind:               ScheduledExportKind;
  recipient_email:    string;
  frequency:          ScheduledExportFrequency;
  scope:              ScheduledExportScope;
  active:             boolean;
  next_run_at:        Date;
  last_run_at:        Date | null;
  last_run_status:    'success' | 'failed' | null;
  created_at:         Date;
  updated_at:         Date;
}

// ── Insert params ─────────────────────────────────────────────────────────────

export interface InsertScheduledExportParams {
  workspace_id:        WorkspaceId;
  created_by_user_id:  UserId;
  kind:                ScheduledExportKind;
  recipient_email:     string;
  frequency:           ScheduledExportFrequency;
  scope:               ScheduledExportScope;
  next_run_at:         Date;
}

// ── Repository ────────────────────────────────────────────────────────────────

export class ScheduledExportsRepository {
  constructor(private readonly db: DatabaseClient) {}

  /** INSERT a new schedule row. Must be called inside a transaction (audit writes alongside). */
  async insert(
    tx: DatabaseClient,
    params: InsertScheduledExportParams,
  ): Promise<ScheduledExportRow> {
    const { rows } = await tx.query<ScheduledExportRow>(INSERT_SCHEDULED_EXPORT, [
      params.workspace_id,
      params.created_by_user_id,
      params.kind,
      params.recipient_email,
      params.frequency,
      JSON.stringify(params.scope),
      params.next_run_at,
    ]);
    return rows[0]!;
  }

  /** Find a single schedule by its id + workspace_id (RBAC safety). */
  async findByIdAndWorkspace(
    id:          ScheduledExportId,
    workspaceId: WorkspaceId,
  ): Promise<ScheduledExportRow | null> {
    const { rows } = await this.db.query<ScheduledExportRow>(SELECT_SCHEDULED_EXPORT_BY_ID, [
      id,
      workspaceId,
    ]);
    return rows[0] ?? null;
  }

  /** List all schedules for a workspace (active + inactive), newest first. */
  async listForWorkspace(workspaceId: WorkspaceId): Promise<ScheduledExportRow[]> {
    const { rows } = await this.db.query<ScheduledExportRow>(LIST_SCHEDULED_EXPORTS, [workspaceId]);
    return rows;
  }

  /**
   * Apply a PATCH update. Caller is responsible for merging unchanged fields
   * (pass existing values for fields not being changed).
   * Must be called inside a transaction.
   */
  async update(
    tx:    DatabaseClient,
    id:    ScheduledExportId,
    workspaceId:    WorkspaceId,
    fields: {
      recipient_email: string;
      frequency:       ScheduledExportFrequency;
      kind:            ScheduledExportKind;
      scope:           ScheduledExportScope;
      active:          boolean;
      next_run_at:     Date;
    },
  ): Promise<ScheduledExportRow | null> {
    const { rows } = await tx.query<ScheduledExportRow>(UPDATE_SCHEDULED_EXPORT, [
      id,
      workspaceId,
      fields.recipient_email,
      fields.frequency,
      fields.kind,
      JSON.stringify(fields.scope),
      fields.active,
      fields.next_run_at,
    ]);
    return rows[0] ?? null;
  }

  /** Hard-delete. Returns deleted id or null if not found. */
  async deleteById(
    tx:          DatabaseClient,
    id:          ScheduledExportId,
    workspaceId: WorkspaceId,
  ): Promise<ScheduledExportId | null> {
    const { rows } = await tx.query<{ id: ScheduledExportId }>(DELETE_SCHEDULED_EXPORT, [
      id,
      workspaceId,
    ]);
    return rows[0]?.id ?? null;
  }

  /**
   * Returns up to 50 active schedules where next_run_at <= now.
   * Uses FOR UPDATE SKIP LOCKED for safe concurrent worker instances.
   * Must be called inside a transaction that was started by the caller.
   */
  async findDue(
    tx:  DatabaseClient,
    now: Date,
  ): Promise<ScheduledExportRow[]> {
    const { rows } = await tx.query<ScheduledExportRow>(SELECT_DUE_SCHEDULED_EXPORTS, [now]);
    return rows;
  }

  /** Records the outcome of a run and advances next_run_at. */
  async updateRunResult(
    tx:          DatabaseClient,
    id:          ScheduledExportId,
    lastRunAt:   Date,
    status:      'success' | 'failed',
    nextRunAt:   Date,
  ): Promise<void> {
    await tx.query(UPDATE_SCHEDULED_EXPORT_RUN_RESULT, [
      id,
      lastRunAt,
      status,
      nextRunAt,
    ]);
  }
}
