/**
 * MagicLinkService — request and consume magic login links.
 *
 * PRD §14.1 "Passwordless magic link":
 *   - POST /auth/magic-link/request  → always 200 (never reveals email existence)
 *   - POST /auth/magic-link/consume  → validates token, creates session
 *
 * Rate limits (enforced by controller via AuthRateLimiter):
 *   - Request: 5 per hour per IP + 5 per hour per email
 *   - Consume: 10 per minute per IP
 *
 * Rules §11.3.3 — never reveal whether an email exists (always-200 on request).
 * Rules §4.7.1  — audit_log written in same transaction as session creation.
 * Rules §5.4.3  — email enqueue happens AFTER transaction commits.
 */

import { AppError }                  from '../../shared/errors/codes.js';
import { AuditActionType }           from '../audit/types.js';
import type { DatabaseTransaction }  from '../../shared/db/types.js';
import type { UsersRepository }      from './users.repository.js';
import type { SessionsRepository }   from './sessions.repository.js';
import type { MagicLinkRepository }  from './magic-link.repository.js';
import type { AuditRepository }      from '../audit/audit.repository.js';
import type { UserId }               from '../../shared/types/branded.js';
import type { AuthSuccessResponse }  from './auth.schemas.js';

/** Dependency interface for async email delivery (Module 10). */
export interface EmailJobEnqueuer {
  enqueueMagicLinkEmail(opts: {
    toEmail:     string;
    rawToken:    string;
    expiresAt:   Date;
    userFullName: string;
  }): Promise<void>;
}

export class MagicLinkService {
  constructor(
    private readonly usersRepo:       UsersRepository,
    private readonly sessionsRepo:    SessionsRepository,
    private readonly magicLinkRepo:   MagicLinkRepository,
    private readonly auditRepo:       AuditRepository,
    private readonly emailEnqueuer:   EmailJobEnqueuer,
    private readonly withTransaction: DatabaseTransaction,
  ) {}

  /**
   * Requests a magic link login email.
   * Always returns void — never throws for unknown email (Rules §11.3.3).
   * Audit is written even for unknown emails so security teams can detect
   * address harvesting attempts via log volume.
   */
  async requestMagicLink(
    email: string,
    meta: { ip?: string; userAgent?: string } = {},
  ): Promise<void> {
    const user = await this.usersRepo.findByEmail(email);

    if (!user) {
      // Silently return — no indication that the email doesn't exist.
      // Do NOT throw or return a different response.
      return;
    }

    let rawToken!: string;
    let expiresAt!: Date;

    await this.withTransaction(async (tx) => {
      const result = await this.magicLinkRepo.insert(user.id, tx);
      rawToken  = result.rawToken;
      expiresAt = result.expiresAt;

      await this.auditRepo.insert(
        {
          workspaceId: null,
          actorUserId: user.id,
          actionType:  AuditActionType.AUTH_MAGIC_LINK_REQUESTED,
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
    await this.emailEnqueuer.enqueueMagicLinkEmail({
      toEmail:      email,
      rawToken,
      expiresAt,
      userFullName: user.full_name,
    });
  }

  /**
   * Consumes a magic link token and creates an authenticated session.
   * Validates: token existence → expiry → not-used → marks used → creates session.
   * All state changes in one transaction.
   */
  async consumeMagicLink(
    rawToken:   string,
    rememberMe: boolean,
    meta: { ip?: string; userAgent?: string } = {},
  ): Promise<AuthSuccessResponse> {
    const link = await this.magicLinkRepo.findByHash(rawToken);

    if (!link) {
      throw new AppError('MAGIC_LINK_INVALID');
    }

    if (link.expires_at < new Date()) {
      throw new AppError('MAGIC_LINK_EXPIRED');
    }

    if (link.used_at !== null) {
      throw new AppError('MAGIC_LINK_USED');
    }

    const user = await this.usersRepo.findById(link.user_id as UserId);
    if (!user) {
      // User deleted after link was issued — treat as invalid
      throw new AppError('MAGIC_LINK_INVALID');
    }

    return this.withTransaction(async (tx) => {
      // Atomic consume — if two requests race, only one succeeds (used_at guard)
      const consumed = await this.magicLinkRepo.markUsed(link.id, tx);
      if (!consumed) {
        throw new AppError('MAGIC_LINK_USED');
      }

      const sessionToken = await this.sessionsRepo.createSession(user.id, tx, {
        rememberMe,
        ip:        meta.ip,
        userAgent: meta.userAgent,
      });

      await this.auditRepo.insert(
        {
          workspaceId: null,
          actorUserId: user.id,
          actionType:  AuditActionType.AUTH_MAGIC_LINK_CONSUMED,
          targetType:  'user',
          targetId:    user.id as string,
          priorState:  null,
          newState:    null,
          metadata:    {
            ip:         meta.ip ?? null,
            user_agent: meta.userAgent ?? null,
          },
        },
        tx,
      );

      const memberships = await this.usersRepo.findMemberships(user.id, tx);
      return {
        session_token: sessionToken,
        user: {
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
          memberships:        memberships.map(m => ({
            membership_id:      m.membership_id,
            workspace_id:       m.workspace_id,
            workspace_name:     m.workspace_name,
            workspace_slug:     m.workspace_slug,
            workspace_logo_url: m.workspace_logo_url,
            workspace_timezone: m.workspace_timezone,
            role:               m.role,
          })),
        },
      };
    });
  }
}
