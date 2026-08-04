/**
 * TotpRepository — reads and writes the users table 2FA columns
 * and the totp_recovery_codes table.
 *
 * Responsibilities:
 *   - Store / clear pending TOTP secret (enrollment flow)
 *   - Promote pending secret to active (verify step)
 *   - Read active secret for login verification
 *   - Manage recovery codes (insert, lookup, mark used, rotate)
 *   - Workspace 2FA enforcement flag queries
 *
 * Rules:
 *   §5.1  — SQL inline in repository per project pattern (no separate .sql files)
 *   §7.8  — No business logic here
 *   §11.4.1 — totp_secret_enc is ALWAYS encrypted; this layer stores/returns
 *              the raw encrypted blob; decryption happens in the service
 */

import type { DatabaseClient } from '../../shared/db/types.js';
import type { UserId }         from '../../shared/types/branded.js';

// ---------------------------------------------------------------------------
// Row types
// ---------------------------------------------------------------------------

export interface TotpStateRow {
  totp_secret_enc:          string | null;
  totp_pending_enc:         string | null;
  totp_pending_expires_at:  Date   | null;
  totp_grace_ends_at:       Date   | null;
}

export interface RecoveryCodeRow {
  id:               string;
  code_hash:        string;
  rotation_count:   number;
  used_at:          Date | null;
  created_at:       Date;
}

// ---------------------------------------------------------------------------
// Repository
// ---------------------------------------------------------------------------

export class TotpRepository {
  constructor(private readonly db: DatabaseClient) {}

  // ──────────────────────────────────────────────────────────────────────────
  // TOTP state on the users row
  // ──────────────────────────────────────────────────────────────────────────

  /** Reads the 2FA-relevant columns from the users row. */
  async getTotpState(
    userId: UserId,
    client: DatabaseClient = this.db,
  ): Promise<TotpStateRow | null> {
    const { rows } = await client.query<TotpStateRow>(
      `SELECT totp_secret_enc, totp_pending_enc,
              totp_pending_expires_at, totp_grace_ends_at
       FROM users
       WHERE id = $1::uuid`,
      [userId],
    );
    return rows[0] ?? null;
  }

  /**
   * Writes the pending encrypted secret and its expiry to the users row.
   * Called during POST /me/2fa/setup.
   */
  async setPendingSecret(
    userId:     UserId,
    encBlob:    string,
    expiresAt:  Date,
    tx:         DatabaseClient,
  ): Promise<void> {
    await tx.query(
      `UPDATE users
       SET totp_pending_enc        = $2::text,
           totp_pending_expires_at = $3::timestamptz,
           updated_at              = now()
       WHERE id = $1::uuid`,
      [userId, encBlob, expiresAt],
    );
  }

  /**
   * Promotes the pending secret to the active secret and clears pending columns.
   * Called inside the verify transaction after code is confirmed valid.
   */
  async activatePendingSecret(
    userId: UserId,
    tx:     DatabaseClient,
  ): Promise<void> {
    await tx.query(
      `UPDATE users
       SET totp_secret_enc          = totp_pending_enc,
           totp_pending_enc         = NULL,
           totp_pending_expires_at  = NULL,
           updated_at               = now()
       WHERE id = $1::uuid`,
      [userId],
    );
  }

  /**
   * Clears both active and pending TOTP secret.
   * Called during DELETE /me/2fa (disable 2FA).
   */
  async clearTotpSecret(userId: UserId, tx: DatabaseClient): Promise<void> {
    await tx.query(
      `UPDATE users
       SET totp_secret_enc         = NULL,
           totp_pending_enc        = NULL,
           totp_pending_expires_at = NULL,
           updated_at              = now()
       WHERE id = $1::uuid`,
      [userId],
    );
  }

  /**
   * Sets or clears the grace deadline for workspace-enforced 2FA.
   * Passing null clears the grace period (user has complied or enforcement removed).
   */
  async setGraceDeadline(
    userId:   UserId,
    deadline: Date | null,
    tx:       DatabaseClient,
  ): Promise<void> {
    await tx.query(
      `UPDATE users
       SET totp_grace_ends_at = $2::timestamptz,
           updated_at         = now()
       WHERE id = $1::uuid`,
      [userId, deadline],
    );
  }

  // ──────────────────────────────────────────────────────────────────────────
  // Recovery codes
  // ──────────────────────────────────────────────────────────────────────────

  /** Fetches all unused recovery codes for the user (for login verification). */
  async getUnusedRecoveryCodes(
    userId: UserId,
    client: DatabaseClient = this.db,
  ): Promise<RecoveryCodeRow[]> {
    const { rows } = await client.query<RecoveryCodeRow>(
      `SELECT id, code_hash, rotation_count, used_at, created_at
       FROM totp_recovery_codes
       WHERE user_id  = $1::uuid
         AND used_at  IS NULL
       ORDER BY created_at ASC`,
      [userId],
    );
    return rows;
  }

  /** Counts unused recovery codes for the user. */
  async countUnusedRecoveryCodes(
    userId: UserId,
    client: DatabaseClient = this.db,
  ): Promise<number> {
    const { rows } = await client.query<{ count: string }>(
      `SELECT COUNT(*) AS count
       FROM totp_recovery_codes
       WHERE user_id = $1::uuid
         AND used_at IS NULL`,
      [userId],
    );
    return parseInt(rows[0]?.count ?? '0', 10);
  }

  /**
   * Marks a specific recovery code as used (single-use enforcement).
   * Uses WHERE used_at IS NULL so concurrent attempts are idempotent.
   */
  async markRecoveryCodeUsed(
    codeId: string,
    tx:     DatabaseClient,
  ): Promise<void> {
    await tx.query(
      `UPDATE totp_recovery_codes
       SET used_at = now()
       WHERE id      = $1::uuid
         AND used_at IS NULL`,
      [codeId],
    );
  }

  /**
   * Deletes ALL recovery codes for a user.
   * Called before inserting a fresh batch (rotation) and on 2FA disable.
   */
  async deleteAllRecoveryCodes(userId: UserId, tx: DatabaseClient): Promise<void> {
    await tx.query(
      `DELETE FROM totp_recovery_codes WHERE user_id = $1::uuid`,
      [userId],
    );
  }

  /**
   * Inserts a batch of pre-hashed recovery codes.
   * `rotationCount` increments on each rotation for audit trail.
   */
  async insertRecoveryCodes(
    userId:         UserId,
    hashedCodes:    string[],
    rotationCount:  number,
    tx:             DatabaseClient,
  ): Promise<void> {
    for (const hash of hashedCodes) {
      await tx.query(
        `INSERT INTO totp_recovery_codes (user_id, code_hash, rotation_count)
         VALUES ($1::uuid, $2::text, $3::integer)`,
        [userId, hash, rotationCount],
      );
    }
  }

  // ──────────────────────────────────────────────────────────────────────────
  // Workspace enforcement
  // ──────────────────────────────────────────────────────────────────────────

  /**
   * Returns the enforce_2fa_for_roles array for a workspace.
   * Returns an empty array when workspace_flags row does not exist yet.
   */
  async getEnforcedRoles(
    workspaceId: string,
    client:      DatabaseClient = this.db,
  ): Promise<string[]> {
    const { rows } = await client.query<{ enforce_2fa_for_roles: string[] }>(
      `SELECT enforce_2fa_for_roles
       FROM workspace_flags
       WHERE workspace_id = $1::uuid`,
      [workspaceId],
    );
    return rows[0]?.enforce_2fa_for_roles ?? [];
  }

  /**
   * Upserts the enforce_2fa_for_roles for a workspace and returns the prior value.
   * Uses SERIALIZABLE-level transaction at the caller.
   */
  async setEnforcedRoles(
    workspaceId:  string,
    roles:        string[],
    tx:           DatabaseClient,
  ): Promise<string[]> {
    const { rows } = await tx.query<{ prior: string[] }>(
      `INSERT INTO workspace_flags (workspace_id, enforce_2fa_for_roles, updated_at)
       VALUES ($1::uuid, $2::text[], now())
       ON CONFLICT (workspace_id) DO UPDATE
         SET enforce_2fa_for_roles = $2::text[],
             updated_at            = now()
       RETURNING (
         SELECT enforce_2fa_for_roles
         FROM workspace_flags
         WHERE workspace_id = $1::uuid
       ) AS prior`,
      [workspaceId, roles],
    );
    return rows[0]?.prior ?? [];
  }

  /**
   * Returns all memberships for a workspace where the member's role is in
   * `roles` AND their totp_secret_enc IS NULL (2FA not yet enabled).
   * Used when enforcement changes to find members who need a grace deadline.
   */
  async getMembersWithoutTotpForRoles(
    workspaceId: string,
    roles:       string[],
    client:      DatabaseClient = this.db,
  ): Promise<Array<{ user_id: UserId; role: string }>> {
    if (roles.length === 0) return [];
    const { rows } = await client.query<{ user_id: UserId; role: string }>(
      `SELECT m.user_id, m.role
       FROM memberships m
       INNER JOIN users u ON u.id = m.user_id
       WHERE m.workspace_id   = $1::uuid
         AND m.role            = ANY($2::text[])
         AND m.status          = 'active'
         AND u.totp_secret_enc IS NULL`,
      [workspaceId, roles],
    );
    return rows;
  }

  /**
   * Returns all workspaces where a user is a member with a specific role,
   * filtered to workspaces that enforce 2FA for that role.
   * Used to check if a user is blocked from disabling 2FA.
   */
  async getWorkspacesEnforcing2faForUser(
    userId: UserId,
    client: DatabaseClient = this.db,
  ): Promise<string[]> {
    const { rows } = await client.query<{ workspace_id: string }>(
      `SELECT m.workspace_id
       FROM memberships m
       INNER JOIN workspace_flags wf ON wf.workspace_id = m.workspace_id
       WHERE m.user_id = $1::uuid
         AND m.status  = 'active'
         AND m.role    = ANY(wf.enforce_2fa_for_roles)`,
      [userId],
    );
    return rows.map(r => r.workspace_id);
  }
}
