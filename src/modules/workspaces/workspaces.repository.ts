/**
 * WorkspacesRepository — all reads and writes against workspaces,
 * workspace_flags, and workspace_billing tables.
 *
 * Rules:
 *   §7.8  — repositories map SQL rows → domain types; no business logic.
 *   §5.1.1 — all SQL lives in .sql files; no inline SQL strings.
 *   §5.4.1 — write methods accept a transaction client for audit co-writes.
 */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join, dirname }  from 'node:path';
import type { DatabaseClient } from '../../shared/db/types.js';
import type { WorkspaceId, UserId } from '../../shared/types/branded.js';

// ── SQL loader ────────────────────────────────────────────────────────────────

const SQL_DIR = join(dirname(fileURLToPath(import.meta.url)), '../../../sql/workspaces');

function sql(filename: string): string {
  return readFileSync(join(SQL_DIR, filename), 'utf8');
}

const SELECT_WITH_FLAGS          = sql('select_workspace_with_flags.sql');
const SELECT_FLAGS               = sql('select_workspace_flags.sql');
const UPSERT_FLAGS               = sql('upsert_workspace_flags.sql');
const SET_PENDING_DELETE         = sql('set_workspace_pending_delete.sql');
const SELECT_PAST_DELETE_AT      = sql('select_workspaces_past_delete_at.sql');
const HARD_DELETE                = sql('hard_delete_workspace.sql');
const SELECT_BILLING             = sql('select_workspace_billing.sql');
// Legacy inline SQL kept for methods not yet migrated to .sql files
// (backwards-compatible — these were inline strings before 0060)

// ── Row types ─────────────────────────────────────────────────────────────────

export interface WorkspaceRow {
  id:                WorkspaceId;
  slug:              string;
  name:              string;
  timezone:          string;
  industry_tag:      string | null;
  logo_url:          string | null;
  logo_storage_key:  string | null;
  retention_months:  number;
  working_days:      number[];
  daily_report_time: string;
  weekly_digest_day: number;
  report_channels:   string[];
  weekend_skip:      boolean;
  pseudonymise:      boolean;
  status:            'active' | 'pending_delete';
  delete_at:         Date | null;
  deleted_at:        Date | null;
  created_at:        Date;
  updated_at:        Date;
}

export interface WorkspaceRowWithRole extends WorkspaceRow {
  membership_id: string;
  my_role:       'admin' | 'manager' | 'developer';
}

/** Extended row returned by select_workspace_with_flags.sql — includes flags and holiday count. */
export interface WorkspaceWithFlagsRow extends WorkspaceRowWithRole {
  leaderboard_enabled:    boolean;
  developer_card_enabled: boolean;
  pseudonymise_names:     boolean;
  flags_updated_at:       Date | null;
  holiday_count_this_year: number;
}

export interface WorkspaceFlagsRow {
  workspace_id:           string;
  leaderboard_enabled:    boolean;
  developer_card_enabled: boolean;
  pseudonymise_names:     boolean;
  updated_at:             Date;
}

export interface WorkspaceBillingRow {
  workspace_id:           string;
  stripe_subscription_id: string | null;
  subscription_status:    string;
  plan_id:                string | null;
  current_period_end:     Date | null;
}

export interface UpdateWorkspaceInput {
  name:              string;
  timezone:          string;
  industry_tag:      string | null;
  retention_months:  number;
  working_days:      number[];
  daily_report_time: string;
  weekly_digest_day: number;
  report_channels:   string[];
  weekend_skip:      boolean;
  pseudonymise:      boolean;
}

export interface PatchFlagsInput {
  leaderboard_enabled:    boolean;
  developer_card_enabled: boolean;
  pseudonymise_names:     boolean;
}

// ── Repository ────────────────────────────────────────────────────────────────

export class WorkspacesRepository {
  constructor(private readonly db: DatabaseClient) {}

  // ── Read ─────────────────────────────────────────────────────────────────────

  /**
   * Returns workspace + flags + holiday_count for a member caller.
   * Used by GET /workspaces/:id (Module 11.1 settings view).
   * Returns null if workspace not found, deleted, or caller is not a member.
   *
   * @example
   * const row = await repo.findWithFlags(workspaceId, userId);
   */
  async findWithFlags(
    workspaceId: WorkspaceId,
    userId:      UserId,
    client:      DatabaseClient = this.db,
  ): Promise<WorkspaceWithFlagsRow | null> {
    const { rows } = await client.query<WorkspaceWithFlagsRow>(
      SELECT_WITH_FLAGS,
      [workspaceId, userId],
    );
    return rows[0] ?? null;
  }

  /**
   * Find workspace + requester's role. Returns null if not found or not a member.
   * Used by existing create/update/delete flows.
   */
  async findByIdForUser(
    workspaceId: WorkspaceId,
    userId:      UserId,
    client:      DatabaseClient = this.db,
  ): Promise<WorkspaceRowWithRole | null> {
    const { rows } = await client.query<WorkspaceRowWithRole>(
      `SELECT w.id, w.slug, w.name, w.timezone, w.industry_tag,
              w.logo_url, w.logo_storage_key, w.retention_months,
              w.working_days, w.daily_report_time, w.weekly_digest_day,
              w.report_channels, w.weekend_skip, w.pseudonymise,
              w.status, w.delete_at, w.deleted_at, w.created_at, w.updated_at,
              m.id AS membership_id, m.role AS my_role
       FROM workspaces w
       INNER JOIN memberships m
         ON  m.workspace_id = w.id
         AND m.user_id      = $2::uuid
         AND m.status       = 'active'
       WHERE w.id         = $1::uuid
         AND w.deleted_at IS NULL`,
      [workspaceId, userId],
    );
    return rows[0] ?? null;
  }

  /**
   * Internal fetch — no membership join.
   * Used by update/delete service methods where RbacGuard has verified admin.
   */
  async findById(
    workspaceId: WorkspaceId,
    client:      DatabaseClient = this.db,
  ): Promise<WorkspaceRow | null> {
    const { rows } = await client.query<WorkspaceRow>(
      `SELECT id, slug, name, timezone, industry_tag, logo_url, logo_storage_key,
              retention_months, working_days, daily_report_time, weekly_digest_day,
              report_channels, weekend_skip, pseudonymise,
              status, delete_at, deleted_at, created_at, updated_at
       FROM workspaces
       WHERE id = $1::uuid`,
      [workspaceId],
    );
    return rows[0] ?? null;
  }

  /** Returns all active (non-deleted) workspaces. Used by maintenance workers. */
  async listActive(client: DatabaseClient = this.db): Promise<WorkspaceRow[]> {
    const { rows } = await client.query<WorkspaceRow>(
      `SELECT id, slug, name, timezone, industry_tag, logo_url, logo_storage_key,
              retention_months, working_days, daily_report_time, weekly_digest_day,
              report_channels, weekend_skip, pseudonymise,
              status, delete_at, deleted_at, created_at, updated_at
       FROM workspaces
       WHERE deleted_at IS NULL`,
      [],
    );
    return rows;
  }

  /** Returns true if a slug is already taken (includes soft-deleted rows). */
  async slugExists(slug: string, client: DatabaseClient = this.db): Promise<boolean> {
    const { rows } = await client.query<{ exists: boolean }>(
      `SELECT EXISTS(SELECT 1 FROM workspaces WHERE slug = $1::text) AS exists`,
      [slug],
    );
    return rows[0]?.exists ?? false;
  }

  // ── Flags ─────────────────────────────────────────────────────────────────────

  /**
   * Returns the workspace_flags row. Returns null if no row exists yet
   * (caller treats as all-defaults).
   */
  async findFlags(
    workspaceId: WorkspaceId,
    client:      DatabaseClient = this.db,
  ): Promise<WorkspaceFlagsRow | null> {
    const { rows } = await client.query<WorkspaceFlagsRow>(
      SELECT_FLAGS,
      [workspaceId],
    );
    return rows[0] ?? null;
  }

  /**
   * Upserts workspace_flags with all three boolean values.
   * The service is responsible for merging current values + patch fields
   * before calling this.
   *
   * Must be called inside the same transaction as the audit log writes.
   *
   * @example
   * const flags = await repo.upsertFlags(workspaceId, {
   *   leaderboard_enabled:    true,
   *   developer_card_enabled: false,
   *   pseudonymise_names:     true,
   * }, tx);
   */
  async upsertFlags(
    workspaceId: WorkspaceId,
    input:       PatchFlagsInput,
    tx:          DatabaseClient,
  ): Promise<WorkspaceFlagsRow> {
    const { rows } = await tx.query<WorkspaceFlagsRow>(
      UPSERT_FLAGS,
      [
        workspaceId,
        input.leaderboard_enabled,
        input.developer_card_enabled,
        input.pseudonymise_names,
      ],
    );
    const row = rows[0];
    if (!row) throw new Error('upsert_workspace_flags returned no rows');
    return row;
  }

  // ── Billing ───────────────────────────────────────────────────────────────────

  /**
   * Returns the workspace_billing row for the subscription-status guard check.
   * Returns null if no row exists — caller treats as subscription_status='none'.
   */
  async findBilling(
    workspaceId: WorkspaceId,
    client:      DatabaseClient = this.db,
  ): Promise<WorkspaceBillingRow | null> {
    const { rows } = await client.query<WorkspaceBillingRow>(
      SELECT_BILLING,
      [workspaceId],
    );
    return rows[0] ?? null;
  }

  // ── Write ─────────────────────────────────────────────────────────────────────

  /** Inserts a new workspace. Called inside the creation transaction. */
  async insert(
    input: {
      slug:        string;
      name:        string;
      timezone:    string;
      industryTag: string | null;
    },
    tx: DatabaseClient,
  ): Promise<WorkspaceRow> {
    const { rows } = await tx.query<WorkspaceRow>(
      `INSERT INTO workspaces (slug, name, timezone, industry_tag)
       VALUES ($1,$2,$3,$4)
       RETURNING id, slug, name, timezone, industry_tag, logo_url, logo_storage_key,
                 retention_months, working_days, daily_report_time, weekly_digest_day,
                 report_channels, weekend_skip, pseudonymise,
                 status, delete_at, deleted_at, created_at, updated_at`,
      [input.slug, input.name, input.timezone, input.industryTag],
    );
    const row = rows[0];
    if (!row) throw new Error('insert_workspace returned no rows');
    return row;
  }

  /** Full UPDATE (all settings columns). Service merges prior + patch before calling. */
  async update(
    workspaceId: WorkspaceId,
    input:       UpdateWorkspaceInput,
    tx:          DatabaseClient,
  ): Promise<WorkspaceRow | null> {
    const { rows } = await tx.query<WorkspaceRow>(
      `UPDATE workspaces
       SET name              = $2::text,
           timezone          = $3::text,
           industry_tag      = $4::text,
           retention_months  = $5::smallint,
           working_days      = $6::smallint[],
           daily_report_time = $7::time,
           weekly_digest_day = $8::smallint,
           report_channels   = $9::text[],
           weekend_skip      = $10::boolean,
           pseudonymise      = $11::boolean,
           updated_at        = now()
       WHERE id         = $1::uuid
         AND deleted_at IS NULL
         AND status     = 'active'
       RETURNING id, slug, name, timezone, industry_tag, logo_url, logo_storage_key,
                 retention_months, working_days, daily_report_time, weekly_digest_day,
                 report_channels, weekend_skip, pseudonymise,
                 status, delete_at, deleted_at, created_at, updated_at`,
      [
        workspaceId,
        input.name, input.timezone, input.industry_tag,
        input.retention_months, input.working_days, input.daily_report_time,
        input.weekly_digest_day, input.report_channels, input.weekend_skip,
        input.pseudonymise,
      ],
    );
    return rows[0] ?? null;
  }

  /** Updates logo_url and logo_storage_key atomically. */
  async updateLogo(
    workspaceId:    WorkspaceId,
    logoUrl:        string,
    logoStorageKey: string,
    tx:             DatabaseClient,
  ): Promise<WorkspaceRow | null> {
    const { rows } = await tx.query<WorkspaceRow>(
      `UPDATE workspaces
       SET logo_url         = $2::text,
           logo_storage_key = $3::text,
           updated_at       = now()
       WHERE id         = $1::uuid
         AND deleted_at IS NULL
       RETURNING id, slug, name, timezone, industry_tag, logo_url, logo_storage_key,
                 retention_months, working_days, daily_report_time, weekly_digest_day,
                 report_channels, weekend_skip, pseudonymise,
                 status, delete_at, deleted_at, created_at, updated_at`,
      [workspaceId, logoUrl, logoStorageKey],
    );
    return rows[0] ?? null;
  }

  /** Clears logo_url and logo_storage_key. Returns the old storage key for S3 cleanup. */
  async removeLogo(
    workspaceId: WorkspaceId,
    tx:          DatabaseClient,
  ): Promise<{ oldStorageKey: string | null } | null> {
    const { rows } = await tx.query<{ old_storage_key: string | null }>(
      `UPDATE workspaces
       SET logo_url         = NULL,
           logo_storage_key = NULL,
           updated_at       = now()
       WHERE id         = $1::uuid
         AND deleted_at IS NULL
       RETURNING logo_storage_key AS old_storage_key`,
      [workspaceId],
    );
    if (!rows[0]) return null;
    return { oldStorageKey: rows[0].old_storage_key };
  }

  /**
   * Transitions workspace to pending_delete + sets delete_at grace window.
   * Returns the updated row for audit logging.
   * Returns null if workspace is already deleted or not in 'active' state.
   */
  async setPendingDelete(
    workspaceId:   WorkspaceId,
    graceInterval: string,     // e.g. '7 days'
    tx:            DatabaseClient,
  ): Promise<{
    id: WorkspaceId; slug: string; name: string;
    status: string; delete_at: Date; deleted_at: Date; updated_at: Date;
  } | null> {
    const { rows } = await tx.query<{
      id: string; slug: string; name: string;
      status: string; delete_at: Date; deleted_at: Date; updated_at: Date;
    }>(SET_PENDING_DELETE, [workspaceId, graceInterval]);
    if (!rows[0]) return null;
    return rows[0] as typeof rows[0] & { id: WorkspaceId };
  }

  /**
   * Hard-delete worker: returns workspace_ids whose grace window has expired.
   * Called by the workspaces.hard_delete BullMQ worker.
   */
  async listPastDeleteAt(
    batchSize: number,
    client:    DatabaseClient = this.db,
  ): Promise<Array<{ id: WorkspaceId }>> {
    const { rows } = await client.query<{ id: string }>(
      SELECT_PAST_DELETE_AT,
      [batchSize],
    );
    return rows as Array<{ id: WorkspaceId }>;
  }

  /**
   * Permanently deletes a workspace row.
   * ON DELETE CASCADE propagates to all child tables except audit_log
   * (which uses ON DELETE SET NULL and is retained 12 months).
   */
  async hardDelete(
    workspaceId: WorkspaceId,
    client:      DatabaseClient = this.db,
  ): Promise<{ id: WorkspaceId; slug: string; name: string } | null> {
    const { rows } = await client.query<{ id: string; slug: string; name: string }>(
      HARD_DELETE,
      [workspaceId],
    );
    if (!rows[0]) return null;
    return rows[0] as { id: WorkspaceId; slug: string; name: string };
  }

  // ── Legacy soft-delete (still used by service during transition) ──────────────

  /** Soft-delete: sets deleted_at = now(). */
  async softDelete(
    workspaceId: WorkspaceId,
    tx:          DatabaseClient,
  ): Promise<{ id: WorkspaceId; slug: string; name: string; deleted_at: Date } | null> {
    const { rows } = await tx.query<{ id: string; slug: string; name: string; deleted_at: Date }>(
      `UPDATE workspaces
       SET deleted_at = now(), updated_at = now()
       WHERE id         = $1::uuid
         AND deleted_at IS NULL
       RETURNING id, slug, name, deleted_at`,
      [workspaceId],
    );
    if (!rows[0]) return null;
    return rows[0] as { id: WorkspaceId; slug: string; name: string; deleted_at: Date };
  }

  /** Lists all active workspaces where userId has an active membership. */
  async listForUser(userId: UserId, client: DatabaseClient = this.db): Promise<WorkspaceRowWithRole[]> {
    const { rows } = await client.query<WorkspaceRowWithRole>(
      `SELECT w.id, w.slug, w.name, w.timezone, w.industry_tag,
              w.logo_url, w.logo_storage_key, w.retention_months,
              w.working_days, w.daily_report_time, w.weekly_digest_day,
              w.report_channels, w.weekend_skip, w.pseudonymise,
              w.status, w.delete_at, w.deleted_at, w.created_at, w.updated_at,
              m.id AS membership_id, m.role AS my_role
       FROM workspaces w
       INNER JOIN memberships m
         ON  m.workspace_id = w.id
         AND m.user_id      = $1::uuid
         AND m.status       = 'active'
       WHERE w.deleted_at IS NULL
       ORDER BY w.created_at ASC`,
      [userId],
    );
    return rows;
  }
}
