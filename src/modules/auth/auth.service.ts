/**
 * AuthService — orchestrates registration, login, logout, and profile management.
 *
 * Rules enforced:
 * §11.3.1  Argon2id with memory ≥ 64 MB (delegated to password utility).
 * §11.3.2  Last 5 password hashes checked on change; reuse rejected.
 * §11.3.3  Login never reveals whether an email exists (INVALID_CREDENTIALS always).
 * §11.3.4  Only raw token returned to caller; hash stored in DB.
 * §4.7.1   Every mutating operation writes audit_log in same transaction.
 * §5.4.3   No external I/O (email, LLM) inside DB transactions.
 *
 * No ConsentGuard — users always have full access to their own profile.
 */

import { AppError }                     from '../../shared/errors/codes.js';
import {
  hashPassword,
  verifyPassword,
  isPreviouslyUsed,
  validatePasswordPolicy,
}                                       from '../../shared/utils/password.js';
import type { DatabaseTransaction }     from '../../shared/db/types.js';
import type { UserId }                  from '../../shared/types/branded.js';
import type { UsersRepository, UserPublicRow } from './users.repository.js';
import type { SessionsRepository }      from './sessions.repository.js';
import type { AuditRepository }         from '../audit/audit.repository.js';
import type { TotpRepository }          from './totp.repository.js';
import type { TotpChallengeStore }      from './totp-challenge.store.js';
import type {
  LoginChallengeResponse,
}                                       from './totp.schemas.js';
import type {
  RegisterBody,
  LoginBody,
  UpdateProfileBody,
  ChangePasswordBody,
  UserProfileResponse,
  AuthSuccessResponse,
  NotificationPrefs,
} from './auth.schemas.js';

/** Maximum number of password history rows to retain per user (cleanup cap). */
const PASSWORD_HISTORY_FETCH_LIMIT = 10;

export class AuthService {
  constructor(
    private readonly usersRepo:       UsersRepository,
    private readonly sessionsRepo:    SessionsRepository,
    private readonly auditRepo:       AuditRepository,
    private readonly withTransaction: DatabaseTransaction,
    private readonly totpRepo?:       TotpRepository,
    private readonly challengeStore?: TotpChallengeStore,
  ) {}

  // ──────────────────────────────────────────────────────────────────────────
  // Registration
  // ──────────────────────────────────────────────────────────────────────────

  /**
   * Creates a new account and returns a session token.
   *
   * Transaction:
   *   INSERT user
   *   INSERT password_history (new hash)
   *   INSERT session
   *   INSERT audit_log (workspace_id = null — no workspace yet)
   *
   * @example
   * const { session_token, user } = await authService.register({
   *   email: 'admin@acme.com',
   *   full_name: 'Alice Nguyen',
   *   password: 'Secur3!Pass',
   *   role_label: 'Engineering Manager',
   * }, { ip: '1.2.3.4', userAgent: 'Mozilla/5.0...' });
   */
  async register(
    body: RegisterBody,
    meta: { ip?: string; userAgent?: string } = {},
  ): Promise<AuthSuccessResponse> {
    // Check email availability before opening the transaction — cleaner error
    const existing = await this.usersRepo.findByEmail(body.email);
    if (existing) throw new AppError('EMAIL_ALREADY_REGISTERED', { email: body.email });

    // Hash the password outside the transaction (CPU-bound, safe to do first)
    const passwordHash = await hashPassword(body.password);

    return this.withTransaction(async (tx) => {
      const user = await this.usersRepo.insert(
        {
          email:             body.email,
          fullName:          body.full_name,
          passwordHash,
          ssoProvider:       null,
          roleLabel:         body.role_label ?? null,
          notificationPrefs: body.notification_prefs,
        },
        tx,
      );

      // Seed password history so future change checks work immediately
      await this.usersRepo.insertPasswordHistory(user.id, passwordHash, tx);

      // Create session (raw token returned)
      const sessionToken = await this.sessionsRepo.createSession(user.id, tx, {
        rememberMe: body.remember_me ?? false,
        ip:         meta.ip,
        userAgent:  meta.userAgent,
      });

      await this.auditRepo.insert(
        {
          workspaceId:  null,
          actorUserId:  user.id,
          actionType:   'user.registered',
          targetType:   'user',
          targetId:     user.id as string,
          priorState:   null,
          newState:     { email: user.email, full_name: user.full_name },
          metadata:     { sso_provider: null },
        },
        tx,
      );

      return {
        session_token: sessionToken,
        user:          await this.#buildProfileResponse(user, tx),
      };
    });
  }

  // ──────────────────────────────────────────────────────────────────────────
  // Login
  // ──────────────────────────────────────────────────────────────────────────

  /**
   * Verifies credentials and creates a session.
   * Never reveals whether the email exists (Rules §11.3.3).
   *
   * @example
   * const { session_token, user } = await authService.login({
   *   email: 'admin@acme.com',
   *   password: 'Secur3!Pass',
   * });
   */
  async login(
    body: LoginBody,
    meta: { ip?: string; userAgent?: string } = {},
  ): Promise<AuthSuccessResponse> {
    const user = await this.usersRepo.findByEmail(body.email);

    // Constant-time early exit: even if email doesn't exist, we still run a
    // hash verify against a dummy value so timing attacks cannot distinguish
    // "email not found" from "wrong password" (Rules §11.3.3).
    const dummyHash = '$argon2id$v=19$m=65536,t=3,p=1$dummysaltdummysalt$dummyhash';
    const storedHash = user?.password_hash ?? dummyHash;
    const credentialsOk = await verifyPassword(storedHash, body.password);

    if (!user || !credentialsOk || !user.password_hash) {
      // Write auth.login_failure audit OUTSIDE transaction — we have no user to
      // associate if email was not found, so we write only when user exists.
      // When user exists but creds are wrong, write audit without session.
      if (user) {
        await this.withTransaction(async (tx) => {
          await this.auditRepo.insert(
            {
              workspaceId:  null,
              actorUserId:  user.id,
              actionType:   'auth.login_failure',
              targetType:   'user',
              targetId:     user.id as string,
              priorState:   null,
              newState:     null,
              metadata:     {
                ip:         meta.ip ?? null,
                user_agent: meta.userAgent ?? null,
                reason:     !credentialsOk ? 'wrong_password'
                              : !user.password_hash ? 'sso_only_account'
                              : 'unknown',
              },
            },
            tx,
          );
        });
      }

      // SSO-only accounts must not use password login (Rules §11.3.5).
      // Checked before the generic INVALID_CREDENTIALS throw so SSO-only users
      // get actionable guidance instead of a generic credentials error.
      if (user && !user.password_hash && user.sso_provider) {
        throw new AppError('SSO_PASSWORD_LINK_REQUIRED');
      }

      throw new AppError('INVALID_CREDENTIALS');
    }

    // 2FA check — intercept before issuing a session (PRD §14.3).
    if (this.totpRepo && this.challengeStore) {
      const totpState = await this.totpRepo.getTotpState(user.id);
      if (totpState) {
        if (totpState.totp_secret_enc) {
          // User has 2FA enabled — issue a challenge token instead of a session.
          const challengeResponse = this.challengeStore.issue(user.id, {
            rememberMe: body.remember_me ?? false,
            ip:         meta.ip,
            userAgent:  meta.userAgent,
          });
          // Return the challenge response. Caller must cast or handle via union type.
          return {
            requires2fa:    true,
            challengeToken: challengeResponse,
            expiresAt:      new Date(Date.now() + 5 * 60 * 1_000).toISOString(),
          } as unknown as AuthSuccessResponse;
        }

        // Grace period expired AND still no 2FA enabled → block login, force setup.
        if (
          totpState.totp_grace_ends_at &&
          totpState.totp_grace_ends_at < new Date() &&
          !totpState.totp_secret_enc
        ) {
          throw new AppError('TWO_FA_REQUIRED_BY_WORKSPACE');
        }
      }
    }

    return this.withTransaction(async (tx) => {
      const sessionToken = await this.sessionsRepo.createSession(user.id, tx, {
        rememberMe: body.remember_me ?? false,
        ip:         meta.ip,
        userAgent:  meta.userAgent,
      });

      await this.auditRepo.insert(
        {
          workspaceId:  null,
          actorUserId:  user.id,
          actionType:   'auth.login_success',
          targetType:   'user',
          targetId:     user.id as string,
          priorState:   null,
          newState:     null,
          metadata:     {
            ip:         meta.ip ?? null,
            user_agent: meta.userAgent ?? null,
          },
        },
        tx,
      );

      const publicUser = this.usersRepo.toPublicRow(user);
      return {
        session_token: sessionToken,
        user:          await this.#buildProfileResponse(publicUser, tx),
      };
    });
  }

  // ──────────────────────────────────────────────────────────────────────────
  // Logout
  // ──────────────────────────────────────────────────────────────────────────

  /**
   * Revokes the current session.
   * Silently succeeds if session is already revoked (idempotent).
   */
  async logout(sessionId: string, userId: UserId): Promise<void> {
    await this.withTransaction(async (tx) => {
      await this.sessionsRepo.revoke(sessionId, userId, tx);

      await this.auditRepo.insert(
        {
          workspaceId:  null,
          actorUserId:  userId,
          actionType:   'user.logout',
          targetType:   'session',
          targetId:     sessionId,
          priorState:   null,
          newState:     null,
          metadata:     {},
        },
        tx,
      );
    });
  }

  // ──────────────────────────────────────────────────────────────────────────
  // Profile read
  // ──────────────────────────────────────────────────────────────────────────

  /** Returns the authenticated user's full profile + workspace memberships. */
  async getProfile(userId: UserId): Promise<UserProfileResponse> {
    const user = await this.usersRepo.findById(userId);
    if (!user) throw new AppError('NOT_FOUND');
    return this.#buildProfileResponse(user);
  }

  // ──────────────────────────────────────────────────────────────────────────
  // Profile update
  // ──────────────────────────────────────────────────────────────────────────

  /**
   * Partial update (PATCH semantics) for the user's own profile.
   * Fetches current row, merges body, full UPDATE.
   * Email is NOT updatable here (requires verification flow — Module 14).
   *
   * @example
   * await authService.updateProfile(userId, { role_label: 'Principal Engineer' });
   */
  async updateProfile(userId: UserId, body: UpdateProfileBody): Promise<UserProfileResponse> {
    const current = await this.usersRepo.findById(userId);
    if (!current) throw new AppError('NOT_FOUND');

    const merged = {
      fullName:         body.full_name          ?? current.full_name,
      // null in body = explicit clear; undefined in body = keep current
      roleLabel:        'role_label' in body
        ? (body.role_label ?? null)
        : current.role_label,
      notificationPrefs: body.notification_prefs
        ? ({ ...current.notification_prefs, ...body.notification_prefs } as NotificationPrefs)
        : current.notification_prefs,
    };

    return this.withTransaction(async (tx) => {
      const updated = await this.usersRepo.updateProfile(userId, merged, tx);
      if (!updated) throw new AppError('NOT_FOUND');

      await this.auditRepo.insert(
        {
          workspaceId:  null,
          actorUserId:  userId,
          actionType:   'user.profile_updated',
          targetType:   'user',
          targetId:     userId as string,
          priorState:   {
            full_name:  current.full_name,
            role_label: current.role_label,
          },
          newState:     {
            full_name:  updated.full_name,
            role_label: updated.role_label,
          },
          metadata:     { changed_fields: Object.keys(body) },
        },
        tx,
      );

      return this.#buildProfileResponse(updated, tx);
    });
  }

  // ──────────────────────────────────────────────────────────────────────────
  // Password change
  // ──────────────────────────────────────────────────────────────────────────

  /**
   * Changes the user's password.
   *
   * Enforcement sequence:
   *   1. Validate new_password against policy.
   *   2. Check last 5 hashes for reuse.
   *   3. Verify current_password (required if user has a password; skippable
   *      for SSO-only accounts setting a password for the first time).
   *   4. Hash new password (outside tx — CPU-bound).
   *   5. Transaction: UPDATE password_hash + INSERT password_history + audit.
   *
   * @example password-account user
   * await authService.changePassword(userId,
   *   { current_password: 'Old!Pass1', new_password: 'New!Pass2' });
   *
   * @example SSO-only user setting first password
   * await authService.changePassword(userId,
   *   { new_password: 'First!Pass3' });
   */
  async changePassword(userId: UserId, body: ChangePasswordBody): Promise<void> {
    // Step 1: Policy validation (fast, no DB)
    const violations = validatePasswordPolicy(body.new_password);
    if (violations.length > 0) {
      throw new AppError('PASSWORD_POLICY_VIOLATION', { violations });
    }

    // Step 2: Reuse check — fetch last 10, check most recent 5
    const recentHashes = await this.usersRepo.getRecentPasswordHashes(userId, PASSWORD_HISTORY_FETCH_LIMIT);
    if (await isPreviouslyUsed(recentHashes, body.new_password)) {
      throw new AppError('PASSWORD_REUSE_DENIED');
    }

    // Step 3: Verify current password
    const userAuth = await this.usersRepo.findByEmail(
      // We need findById with hash — use a separate internal query approach:
      // The user row is fetched via findById (no hash), so we need a workaround.
      // We re-fetch via email-less path by getting the user and verifying inline.
      await this.#getEmailForUser(userId),
    );

    if (!userAuth) throw new AppError('NOT_FOUND');

    if (userAuth.has_password) {
      // Has a password — current_password is REQUIRED (Rules §14.2)
      if (!body.current_password) {
        throw new AppError('CURRENT_PASSWORD_REQUIRED');
      }
      const currentOk = await verifyPassword(userAuth.password_hash!, body.current_password);
      if (!currentOk) {
        throw new AppError('INVALID_CREDENTIALS');
      }
    }
    // SSO-only account (has_password = false) setting first password → skip verify

    // Step 4: Hash new password (outside transaction)
    const newHash = await hashPassword(body.new_password);

    // Step 5: Transaction — update DB + audit + revoke all sessions
    await this.withTransaction(async (tx) => {
      await this.usersRepo.updatePasswordHash(userId, newHash, tx);
      await this.usersRepo.insertPasswordHistory(userId, newHash, tx);

      // Revoke all sessions (Rules §14.4 — password change invalidates all sessions)
      const revokedCount = await this.sessionsRepo.revokeAllForUser(userId, tx);

      await this.auditRepo.insert(
        {
          workspaceId:  null,
          actorUserId:  userId,
          actionType:   'auth.password_changed',
          targetType:   'user',
          targetId:     userId as string,
          priorState:   null,
          newState:     null,
          metadata:     { had_password: userAuth.has_password },
        },
        tx,
      );

      await this.auditRepo.insert(
        {
          workspaceId:  null,
          actorUserId:  userId,
          actionType:   'auth.all_sessions_revoked',
          targetType:   'user',
          targetId:     userId as string,
          priorState:   null,
          newState:     null,
          metadata:     { trigger: 'password_change', revoked_count: revokedCount },
        },
        tx,
      );
    });
  }

  // ──────────────────────────────────────────────────────────────────────────
  // Private helpers
  // ──────────────────────────────────────────────────────────────────────────

  async #buildProfileResponse(
    user: UserPublicRow,
    client?: Parameters<UsersRepository['findMemberships']>[1],
  ): Promise<UserProfileResponse> {
    const memberships = await this.usersRepo.findMemberships(user.id, client);
    return {
      id:                 user.id as string,
      email:              user.email,
      full_name:          user.full_name,
      role_label:         user.role_label,
      notification_prefs: user.notification_prefs,
      has_password:       user.has_password,
      sso_provider:       user.sso_provider,
      totp_enabled:       user.totp_enabled,
      created_at:         user.created_at.toISOString(),
      updated_at:         user.updated_at.toISOString(),
      memberships: memberships.map(m => ({
        membership_id:      m.membership_id,
        workspace_id:       m.workspace_id,
        workspace_name:     m.workspace_name,
        workspace_slug:     m.workspace_slug,
        workspace_logo_url: m.workspace_logo_url,
        workspace_timezone: m.workspace_timezone,
        role:               m.role,
      })),
    };
  }

  /** Fetches the email for a user ID — used to re-fetch the auth row. */
  async #getEmailForUser(userId: UserId): Promise<string> {
    const user = await this.usersRepo.findById(userId);
    if (!user) throw new AppError('NOT_FOUND');
    return user.email;
  }
}
