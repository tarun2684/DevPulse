/**
 * snapshots.repository.ts — Data access layer for Module 13.4 Shareable Snapshots.
 *
 * SQL loaded at module initialisation via readFileSync (same pattern as other repos).
 * All writes that need transaction isolation are called with an explicit tx client.
 *
 * token_hash is the SHA-256 hex of the raw access token — the raw token is
 * never stored.  The repository accepts and returns only the hash.
 */

import { readFileSync } from 'node:fs';
import { resolve }      from 'node:path';
import type { Pool } from 'pg';
import type { DatabaseClient } from '../../shared/db/types.js';
import type { WorkspaceId, UserId } from '../../shared/types/branded.js';
import type { SnapshotScope, ViewKind } from './snapshots.schemas.js';

// ── Branded types ─────────────────────────────────────────────────────────────

export type SnapshotId = string & { readonly __brand: 'SnapshotId' };

// ── Row shape ─────────────────────────────────────────────────────────────────

/** Full row as returned by the DB — includes rendered_payload and token_hash. */
export interface SnapshotFullRow {
  id:                  string;
  workspace_id:        string;
  created_by_user_id:  string | null;
  view_kind:           ViewKind;
  scope:               SnapshotScope;
  rendered_payload:    Record<string, unknown>;
  token_hash:          string;
  created_at:          Date;
  expires_at:          Date;
  extended_count:      number;
  revoked_at:          Date | null;
  view_count:          number;
  last_viewed_at:      Date | null;
}

/** Management row — no rendered_payload, no token_hash (list + id lookups). */
export interface SnapshotManagementRow {
  id:                  string;
  workspace_id:        string;
  created_by_user_id:  string | null;
  view_kind:           ViewKind;
  scope:               SnapshotScope;
  created_at:          Date;
  expires_at:          Date;
  extended_count:      number;
  revoked_at:          Date | null;
  view_count:          number;
  last_viewed_at:      Date | null;
}

// ── SQL loader ────────────────────────────────────────────────────────────────

const sql = (file: string): string =>
  readFileSync(resolve('sql/snapshots', file), 'utf8');

const INSERT_SNAPSHOT              = sql('insert_snapshot.sql');
const SELECT_BY_TOKEN_HASH         = sql('select_snapshot_by_token_hash.sql');
const SELECT_BY_ID                 = sql('select_snapshot_by_id.sql');
const SELECT_FOR_WORKSPACE         = sql('select_snapshots_for_workspace.sql');
const UPDATE_VIEWED                = sql('update_snapshot_viewed.sql');
const UPDATE_EXTEND                = sql('update_snapshot_extend.sql');
const UPDATE_REVOKED               = sql('update_snapshot_revoked.sql');
const DELETE_SNAPSHOT              = sql('delete_snapshot.sql');
const SELECT_FOR_CLEANUP           = sql('select_snapshots_for_cleanup.sql');
const DELETE_BY_ID_INTERNAL        = sql('delete_snapshot_by_id_internal.sql');

// ── Insert params ─────────────────────────────────────────────────────────────

export interface InsertSnapshotParams {
  workspaceId:      WorkspaceId;
  createdByUserId:  UserId | null;
  viewKind:         ViewKind;
  scope:            SnapshotScope;
  renderedPayload:  Record<string, unknown>;
  tokenHash:        string;
  expiresAt:        Date;
}

// ── Repository ────────────────────────────────────────────────────────────────

export class SnapshotsRepository {
  constructor(private readonly pool: Pool) {}

  // ── Writes ──────────────────────────────────────────────────────────────────

  /** Insert a new snapshot. Caller provides a tx client for transactional audit. */
  async insert(
    params: InsertSnapshotParams,
    tx: DatabaseClient,
  ): Promise<SnapshotFullRow> {
    const { rows } = await tx.query<SnapshotFullRow>(INSERT_SNAPSHOT, [
      params.workspaceId,
      params.createdByUserId,
      params.viewKind,
      JSON.stringify(params.scope),
      JSON.stringify(params.renderedPayload),
      params.tokenHash,
      params.expiresAt,
    ]);
    return rows[0]!;
  }

  /**
   * Increment view_count + set last_viewed_at.
   * Fire-and-forget friendly — errors are non-fatal (the content has been
   * returned already). Caller decides whether to await.
   */
  async markViewed(id: SnapshotId): Promise<void> {
    await this.pool.query(UPDATE_VIEWED, [id]);
  }

  /**
   * Extend expires_at and increment extended_count.
   * WHERE extended_count < 3 is enforced in the SQL.
   * Returns null when the guard condition prevented the update (already at limit
   * or snapshot not found / revoked).
   */
  async extend(
    id:          SnapshotId,
    workspaceId: WorkspaceId,
    newExpiresAt: Date,
    tx:          DatabaseClient,
  ): Promise<SnapshotManagementRow | null> {
    const { rows } = await tx.query<SnapshotManagementRow>(UPDATE_EXTEND, [
      id,
      workspaceId,
      newExpiresAt,
    ]);
    return rows[0] ?? null;
  }

  /**
   * Revoke a snapshot. Idempotent — re-revoking returns null.
   */
  async revoke(
    id:          SnapshotId,
    workspaceId: WorkspaceId,
    tx:          DatabaseClient,
  ): Promise<{ id: string; revoked_at: Date } | null> {
    const { rows } = await tx.query<{ id: string; revoked_at: Date }>(UPDATE_REVOKED, [
      id,
      workspaceId,
    ]);
    return rows[0] ?? null;
  }

  /**
   * Hard-delete by id (admin endpoint). Returns the deleted id or null if not found.
   */
  async deleteById(
    id:          SnapshotId,
    workspaceId: WorkspaceId,
    tx:          DatabaseClient,
  ): Promise<string | null> {
    const { rows } = await tx.query<{ id: string }>(DELETE_SNAPSHOT, [
      id,
      workspaceId,
    ]);
    return rows[0]?.id ?? null;
  }

  /** Cleanup worker: hard-delete a single row by id (no workspace scope). */
  async deleteByIdInternal(id: string): Promise<void> {
    await this.pool.query(DELETE_BY_ID_INTERNAL, [id]);
  }

  // ── Reads ───────────────────────────────────────────────────────────────────

  /** Public token lookup — returns full row including rendered_payload. */
  async findByTokenHash(tokenHash: string): Promise<SnapshotFullRow | null> {
    const { rows } = await this.pool.query<SnapshotFullRow>(SELECT_BY_TOKEN_HASH, [
      tokenHash,
    ]);
    return rows[0] ?? null;
  }

  /** Management lookup by id + workspace. Returns management row (no payload). */
  async findById(
    id:          SnapshotId,
    workspaceId: WorkspaceId,
  ): Promise<SnapshotManagementRow | null> {
    const { rows } = await this.pool.query<SnapshotManagementRow>(SELECT_BY_ID, [
      id,
      workspaceId,
    ]);
    return rows[0] ?? null;
  }

  /** Paginated list for a workspace. Returns management rows. */
  async listForWorkspace(params: {
    workspaceId:     WorkspaceId;
    cursorCreatedAt: Date | null;
    cursorId:        SnapshotId | null;
    pageSize:        number;
  }): Promise<SnapshotManagementRow[]> {
    const { rows } = await this.pool.query<SnapshotManagementRow>(SELECT_FOR_WORKSPACE, [
      params.workspaceId,
      params.cursorCreatedAt,
      params.cursorId,
      params.pageSize,
    ]);
    return rows;
  }

  /** Cleanup worker: find rows eligible for hard deletion. */
  async findExpiredForCleanup(): Promise<Array<{ id: string }>> {
    const { rows } = await this.pool.query<{ id: string }>(SELECT_FOR_CLEANUP, []);
    return rows;
  }
}
