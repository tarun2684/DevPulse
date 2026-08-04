/**
 * PasswordResetService — request and consume password reset tokens.
 *
 * PRD §14.1 "Password reset":
 *   - POST /auth/password-reset/request  → always 200 (never reveals email existence)
 *   - POST /auth/password-reset/consume  → validates token, sets new password,
 *                                          revokes ALL existing sessions
 *
 * Rules §11.3.3 — never reveal whether an email exists (always-200 on request).
 * Rules §4.7.1  — audit_log written in same transaction as password update.
 * Rules §5.4.3  — email enqueue happens AFTER transaction commits.
 * Rules §11.3.2 — last 5 password hashes checked for reuse.
 */

import { AppError }                      from '../../shared/errors/codes.js';
import {
  hashPassword,
  isPreviouslyUsed,
  validatePasswordPolicy,
}                                        from '../../shared/utils/password.js';
import { AuditActionType }               from '../audit/types.js';
import type { DatabaseTransaction }      from '../../shared/db/types.js';
import type { UsersRepository }          from './users.repository.js';
import type { SessionsRepository }       from './sessions.repository.js';
import type { PasswordResetRepository }  from './password-reset.repository.js';
import type { AuditRepository }          from '../audit/audit.repository.js';
import type { UserId }                   from '../../shared/types/branded.js';

/** Maximum password history rows to fetch for reuse check. */
const PASSWORD_HISTORY_FETCH_LIMIT = 10;

/** Dependency interface for async email delivery (Module 10). */
export interface PasswordResetEmailEnqueuer {
  enqueuePasswordResetEmail(opts: {
    toEmail:      string;
    rawToken:     string;
    expiresAt:    Date;
    userFullName: string;
  }): Promise<void>;
}

export class PasswordResetService {
  constructor(
    private readonly usersRepo:        UsersRepository,
    private readonly sessionsRepo:     SessionsRepository,
    private readonly resetRepo:        PasswordResetRepository,
    private readonly auditRepo:        AuditRepository,
    private readonly emailEnqueuer:    PasswordResetEmailEnqueuer,
    private readonly withTransaction:  DatabaseTransaction,
  ) {}

  /**
   * Requests a password reset email.
   * Always returns void — never throws for unknown email (Rules §11.3.3).
   */
  async requestReset(
    email: string,
    meta: { ip?: string; userAgent?: string } = {},
  ): Promise<void> {
    const user = await this.usersRepo.findByEmail(email);

    if (!user) {
      // Silent return — no indication email doesn't exist.
      return;
    }

    let rawToken!: string;
    let expiresAt!: Date;

    await this.withTransaction(async (tx) => {
      const result = await this.resetRepo.insert(user.id, tx);
      rawToken  = result.rawToken;
      expiresAt = result.expiresAt;

      await this.auditRepo.insert(
        {
          workspaceId: null,
          actorUserId: user.id,
          actionType:  AuditActionType.AUTH_PASSWORD_RESET_REQUESTED,
          targetType:  'user',
          targetId:    user.id as string,
          priorState:  null,
          newState:    null,
          metadata:    { ip: meta.ip ?? null },
        },
        tx,
      );
    });

    // Email enqueued AFTER transaction commits (Rules §5.4.3).
    await this.emailEnqueuer.enqueuePasswordResetEmail({
      toEmail:      email,
      rawToken,
      expiresAt,
      userFullName: user.full_name,
    });
  }

  /**
   * Consumes a password reset token:
   *   1. Validates token existence + expiry + not-used.
   *   2. Validates new password policy + reuse check.
   *   3. Transaction:
   *      - marks token used
   *      - updates password_hash + inserts password_history
   *      - revokes ALL sessions for the user (security: compromised creds)
   *      - writes audit_log
   */
  async consumeReset(
    rawToken:    string,
    newPassword: string,
    meta: { ip?: string; userAgent?: string } = {},
  ): Promise<void> {
    const resetToken = await this.resetRepo.findByHash(rawToken);

    if (!resetToken) {
      throw new AppError('PASSWORD_RESET_INVALID');
    }

    if (resetToken.expires_at < new Date()) {
      throw new AppError('PASSWORD_RESET_EXPIRED');
    }

    if (resetToken.used_at !== null) {
      throw new AppError('PASSWORD_RESET_USED');
    }

    const user = await this.usersRepo.findById(resetToken.user_id as UserId);
    if (!user) {
      throw new AppError('PASSWORD_RESET_INVALID');
    }

    // Policy validation (fast, no DB)
    const violations = validatePasswordPolicy(newPassword);
    if (violations.length > 0) {
      throw new AppError('PASSWORD_POLICY_VIOLATION', { violations });
    }

    // Reuse check (before hashing — cheap to do now)
    const recentHashes = await this.usersRepo.getRecentPasswordHashes(
      resetToken.user_id as UserId,
      PASSWORD_HISTORY_FETCH_LIMIT,
    );
    if (await isPreviouslyUsed(recentHashes, newPassword)) {
      throw new AppError('PASSWORD_REUSE_DENIED');
    }

    // Hash outside transaction (CPU-bound)
    const newHash = await hashPassword(newPassword);

    await this.withTransaction(async (tx) => {
      // Atomic consume — guards against concurrent reset requests
      const consumed = await this.resetRepo.markUsed(resetToken.id, tx);
      if (!consumed) {
        throw new AppError('PASSWORD_RESET_USED');
      }

      await this.usersRepo.updatePasswordHash(resetToken.user_id as UserId, newHash, tx);
      await this.usersRepo.insertPasswordHistory(resetToken.user_id as UserId, newHash, tx);

      // Revoke ALL sessions — user was compromised if they needed a reset
      await this.sessionsRepo.revokeAllForUser(resetToken.user_id as UserId, tx);

      await this.auditRepo.insert(
        {
          workspaceId: null,
          actorUserId: resetToken.user_id as UserId,
          actionType:  AuditActionType.AUTH_PASSWORD_RESET_COMPLETED,
          targetType:  'user',
          targetId:    resetToken.user_id,
          priorState:  null,
          newState:    null,
          metadata:    { ip: meta.ip ?? null },
        },
        tx,
      );

      await this.auditRepo.insert(
        {
          workspaceId: null,
          actorUserId: resetToken.user_id as UserId,
          actionType:  AuditActionType.AUTH_ALL_SESSIONS_REVOKED,
          targetType:  'user',
          targetId:    resetToken.user_id,
          priorState:  null,
          newState:    null,
          metadata:    { reason: 'password_reset', ip: meta.ip ?? null },
        },
        tx,
      );
    });
  }
}
