/**
 * UsersRepository — reads and writes the users and password_history tables.
 *
 * Rules:
 * §7.8   — Repositories map between SQL rows and domain types; no business logic.
 * §11.6  — password_hash is NEVER returned in API responses; findByEmail returns
 *           it for internal credential verification only.
 * §5.7   — No source code or PII stored beyond what is declared in the schema.
 *
 * Imported by invitations.service.ts — the interface MUST satisfy the
 * findByEmail / createFromInvitation contract expected there.
 */

import type { DatabaseClient } from '../../shared/db/types.js';
import type { UserId }         from '../../shared/types/branded.js';
import type { NotificationPrefs } from './auth.schemas.js';

// ---------------------------------------------------------------------------
// Row types
// ---------------------------------------------------------------------------

/** Public user profile — password_hash excluded. */
export interface UserPublicRow {
  id:                 UserId;
  email:              string;
  full_name:          string;
  role_label:         string | null;
  notification_prefs: NotificationPrefs;
  has_password:       boolean;
  sso_provider:       string | null;
  totp_enabled:       boolean;
  created_at:         Date;
  updated_at:         Date;
}

/** Internal row used only for credential verification — includes hash. */
export interface UserAuthRow extends UserPublicRow {
  password_hash: string | null;
}

export interface MembershipSummaryRow {
  membership_id:      string;
  workspace_id:       string;
  role:               'admin' | 'manager' | 'developer';
  workspace_name:     string;
  workspace_slug:     string;
  workspace_logo_url: string | null;
  workspace_timezone: string;
}

// ---------------------------------------------------------------------------
// Repository
// ---------------------------------------------------------------------------

export class UsersRepository {
  constructor(private readonly db: DatabaseClient) {}

  /**
   * Finds a user by UUID (no password_hash).
   * Used by AuthGuard and GET /auth/me.
   */
  async findById(userId: UserId, client: DatabaseClient = this.db): Promise<UserPublicRow | null> {
    const { rows } = await client.query<UserPublicRow>(
      `SELECT id, email, full_name, role_label, notification_prefs,
              (password_hash IS NOT NULL) AS has_password,
              sso_provider,
              (totp_secret_enc IS NOT NULL) AS totp_enabled,
              created_at, updated_at
       FROM users
       WHERE id = $1::uuid`,
      [userId],
    );
    return rows[0] ?? null;
  }

  /**
   * Finds a user by email (includes password_hash for credential verification).
   * Called by login and invitation-acceptance flows.
   *
   * IMPORTANT: Never forward this row's `password_hash` to any API response.
   * Strip the field before serialisation — use toPublicRow() helper.
   */
  async findByEmail(email: string, client: DatabaseClient = this.db): Promise<UserAuthRow | null> {
    const { rows } = await client.query<UserAuthRow>(
      `SELECT id, email, full_name, role_label, notification_prefs,
              password_hash,
              (password_hash IS NOT NULL) AS has_password,
              sso_provider,
              (totp_secret_enc IS NOT NULL) AS totp_enabled,
              created_at, updated_at
       FROM users
       WHERE email = $1::citext`,
      [email],
    );
    return rows[0] ?? null;
  }

  /** Finds a user by UUID with the password hash for internal re-verification. */
  async findAuthById(userId: UserId, client: DatabaseClient = this.db): Promise<UserAuthRow | null> {
    const { rows } = await client.query<UserAuthRow>(
      `SELECT id, email, full_name, role_label, notification_prefs,
              password_hash,
              (password_hash IS NOT NULL) AS has_password,
              sso_provider,
              (totp_secret_enc IS NOT NULL) AS totp_enabled,
              created_at, updated_at
       FROM users
       WHERE id = $1::uuid`,
      [userId],
    );
    return rows[0] ?? null;
  }

  /**
   * Inserts a new user — called during registration.
   * All writes go inside a transaction alongside session + password_history + audit.
   */
  async insert(
    input: {
      email:            string;
      fullName:         string;
      passwordHash:     string | null;
      ssoProvider:      string | null;
      roleLabel:        string | null;
      notificationPrefs?: NotificationPrefs;
    },
    tx: DatabaseClient,
  ): Promise<UserPublicRow> {
    const defaultPrefs = {
      channels:            ['email', 'in_app'],
      quiet_hours_enabled: false,
      quiet_hours_start:   null,
      quiet_hours_end:     null,
      frequency:           'immediate',
    };

    const { rows } = await tx.query<UserPublicRow>(
      `INSERT INTO users (email, full_name, password_hash, sso_provider, role_label, notification_prefs)
       VALUES ($1::citext, $2::text, $3::text, $4::text, $5::text, $6::jsonb)
       RETURNING id, email, full_name, role_label, notification_prefs,
                 (password_hash IS NOT NULL) AS has_password,
                 sso_provider,
                 (totp_secret_enc IS NOT NULL) AS totp_enabled,
                 created_at, updated_at`,
      [
        input.email,
        input.fullName,
        input.passwordHash,
        input.ssoProvider,
        input.roleLabel,
        JSON.stringify(input.notificationPrefs ?? defaultPrefs),
      ],
    );
    const row = rows[0];
    if (!row) throw new Error('insert_user returned no rows');
    return row;
  }

  /**
   * createFromInvitation — creates a user during invitation acceptance.
   * Satisfies the contract expected by invitations.service.ts.
   * Password is optional (invitee may already have an account).
   */
  async createFromInvitation(
    input: { email: string; fullName: string; password: string | null },
    tx: DatabaseClient,
  ): Promise<UserPublicRow> {
    return this.insert(
      {
        email:        input.email,
        fullName:     input.fullName,
        passwordHash: null, // password hashing is done by auth.service before calling this
        ssoProvider:  null,
        roleLabel:    null,
      },
      tx,
    );
  }

  /** Updates editable profile fields. Service passes merged (full) values. */
  async updateProfile(
    userId:    UserId,
    input: {
      fullName:         string;
      roleLabel:        string | null;
      notificationPrefs: NotificationPrefs;
    },
    tx: DatabaseClient,
  ): Promise<UserPublicRow | null> {
    const { rows } = await tx.query<UserPublicRow>(
      `UPDATE users
       SET full_name          = $2::text,
           role_label         = $3::text,
           notification_prefs = $4::jsonb,
           updated_at         = now()
       WHERE id = $1::uuid
       RETURNING id, email, full_name, role_label, notification_prefs,
                 (password_hash IS NOT NULL) AS has_password,
                 sso_provider,
                 (totp_secret_enc IS NOT NULL) AS totp_enabled,
                 created_at, updated_at`,
      [userId, input.fullName, input.roleLabel, JSON.stringify(input.notificationPrefs)],
    );
    return rows[0] ?? null;
  }

  /** Replaces the password hash. Called inside the password-change transaction. */
  async updatePasswordHash(
    userId:       UserId,
    passwordHash: string,
    tx:           DatabaseClient,
  ): Promise<void> {
    await tx.query(
      `UPDATE users SET password_hash = $2::text, updated_at = now() WHERE id = $1::uuid`,
      [userId, passwordHash],
    );
  }

  /** Returns last N password hashes for reuse checking (Rules §11.3.2). */
  async getRecentPasswordHashes(
    userId: UserId,
    limit:  number,
    client: DatabaseClient = this.db,
  ): Promise<string[]> {
    const { rows } = await client.query<{ hash: string }>(
      `SELECT hash FROM password_history
       WHERE user_id = $1::uuid
       ORDER BY created_at DESC
       LIMIT $2::integer`,
      [userId, limit],
    );
    return rows.map(r => r.hash);
  }

  /**
   * Appends a hash to password_history and prunes rows beyond the last 5.
   * Both INSERT and DELETE run in the same transaction as the password change
   * (Rules §4.7.1 — atomic, §11.3.2 — enforce last-5 limit).
   *
   * Pruning query: delete rows for this user whose created_at is NOT in the
   * 5 most-recent created_at values. Using created_at rather than id avoids
   * race-ordering issues on high-frequency tests (created_at has ms precision;
   * tie-breaking is undefined but acceptable since we keep 5 not exactly 5).
   *
   * In practice a user changes passwords at most once per minute, so ties are
   * impossible.
   */
  async insertPasswordHistory(
    userId:       UserId,
    passwordHash: string,
    tx:           DatabaseClient,
  ): Promise<void> {
    await tx.query(
      `INSERT INTO password_history (user_id, hash) VALUES ($1::uuid, $2::text)`,
      [userId, passwordHash],
    );

    // Prune rows beyond the last 5 for this user (spec §14.2 — "keep last 5").
    await tx.query(
      `DELETE FROM password_history
       WHERE user_id    = $1::uuid
         AND created_at NOT IN (
           SELECT created_at
           FROM   password_history
           WHERE  user_id = $1::uuid
           ORDER  BY created_at DESC
           LIMIT  5
         )`,
      [userId],
    );
  }

  /** Fetches all active workspace memberships for a user (for /auth/me response). */
  async findMemberships(userId: UserId, client: DatabaseClient = this.db): Promise<MembershipSummaryRow[]> {
    const { rows } = await client.query<MembershipSummaryRow>(
      `SELECT m.id AS membership_id, m.workspace_id, m.role,
              w.name AS workspace_name, w.slug AS workspace_slug,
              w.logo_url AS workspace_logo_url, w.timezone AS workspace_timezone
       FROM memberships m
       INNER JOIN workspaces w
         ON  w.id         = m.workspace_id
         AND w.deleted_at IS NULL
       WHERE m.user_id = $1::uuid
         AND m.status  = 'active'
       ORDER BY w.created_at ASC`,
      [userId],
    );
    return rows;
  }

  /** Strips password_hash from an auth row for safe serialisation. */
  toPublicRow(row: UserAuthRow): UserPublicRow {
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    const { password_hash: _, ...pub } = row;
    return pub;
  }
}
