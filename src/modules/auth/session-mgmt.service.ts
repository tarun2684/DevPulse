/**
 * SessionMgmtService — Module 14.4 Session Management business logic.
 *
 * Handles the four session management operations:
 *   listSessions        — list active sessions for the authenticated user
 *   revokeSession       — revoke a single session by ID
 *   revokeOtherSessions — revoke all sessions except the current one
 *   revokeAllSessions   — revoke ALL sessions including the current one
 *
 * Security-triggered mass revocations (password change, 2FA state change,
 * role demotion) are handled by calling SessionsRepository.revokeAllForUser /
 * revokeOthersForUser directly from their respective service (not here), so
 * the audit entry can reference the triggering action type.
 *
 * Rules:
 *   §4.7.1  — Audit written in same transaction as the revocation.
 *   §5.4.3  — No external I/O inside a transaction.
 *   §11.3.4 — Raw token never logged or returned; only hash stored.
 */

import { AppError }                from '../../shared/errors/codes.js';
import type { DatabaseTransaction } from '../../shared/db/types.js';
import type { UserId }              from '../../shared/types/branded.js';
import type { SessionsRepository }  from './sessions.repository.js';
import { maskIp }                   from './sessions.repository.js';
import type { AuditRepository }     from '../audit/audit.repository.js';
import type { SessionListResponse } from './session.schemas.js';

export class SessionMgmtService {
  constructor(
    private readonly sessionsRepo:   SessionsRepository,
    private readonly auditRepo:      AuditRepository,
    private readonly withTransaction: DatabaseTransaction,
  ) {}

  // ──────────────────────────────────────────────────────────────────────────
  // List active sessions
  // ──────────────────────────────────────────────────────────────────────────

  /**
   * Returns all active sessions for the requesting user, sorted by
   * last_active DESC. The current session is marked with isCurrent=true.
   * IP addresses are masked before returning (last two octets replaced with *).
   *
   * @example
   * const list = await sessionMgmt.listSessions(userId, currentSessionId);
   */
  async listSessions(
    userId:           UserId,
    currentSessionId: string,
  ): Promise<SessionListResponse> {
    const rows = await this.sessionsRepo.findAllActiveForUser(userId);

    const sessions = rows.map(row => ({
      id:             row.id,
      deviceLabel:    row.device_label,
      parsedPlatform: (row.parsed_platform ?? 'unknown') as
        'web' | 'ios' | 'android' | 'api' | 'unknown',
      parsedLocation: row.parsed_location,
      ip:             maskIp(row.ip),
      userAgent:      row.user_agent ? row.user_agent.slice(0, 120) : null,
      createdAt:      row.created_at.toISOString(),
      lastActive:     row.last_active.toISOString(),
      expiresAt:      row.expires_at.toISOString(),
      isCurrent:      row.id === currentSessionId,
    }));

    return { sessions };
  }

  // ──────────────────────────────────────────────────────────────────────────
  // Revoke a single session
  // ──────────────────────────────────────────────────────────────────────────

  /**
   * Revokes a specific session by ID.
   * Scoped by userId — a user can only revoke their own sessions.
   * Returns `true` when the caller should clear their own session cookie
   * (i.e. they just revoked their current session).
   *
   * Writes audit 'auth.session_revoked' in the same transaction.
   */
  async revokeSession(
    userId:           UserId,
    targetSessionId:  string,
    currentSessionId: string,
    meta: { ip?: string; userAgent?: string },
  ): Promise<{ clearedCurrentSession: boolean }> {
    const revoked = await this.withTransaction(async (tx) => {
      const ok = await this.sessionsRepo.revoke(targetSessionId, userId, tx);
      if (!ok) throw new AppError('NOT_FOUND');

      await this.auditRepo.insert(
        {
          workspaceId:  null,
          actorUserId:  userId,
          actionType:   'auth.session_revoked',
          targetType:   'session',
          targetId:     targetSessionId,
          priorState:   null,
          newState:     { revoked_at: new Date().toISOString() },
          metadata:     {
            target_session_id: targetSessionId,
            is_current:        targetSessionId === currentSessionId,
            ip:                meta.ip ?? null,
            user_agent:        meta.userAgent ?? null,
          },
        },
        tx,
      );

      return ok;
    });

    return { clearedCurrentSession: revoked && targetSessionId === currentSessionId };
  }

  // ──────────────────────────────────────────────────────────────────────────
  // Revoke all OTHER sessions
  // ──────────────────────────────────────────────────────────────────────────

  /**
   * Revokes every session for the user except the current one.
   * Used by "Sign out all other devices."
   *
   * Writes audit 'auth.other_sessions_revoked' in the same transaction.
   */
  async revokeOtherSessions(
    userId:           UserId,
    currentSessionId: string,
    meta: { ip?: string; userAgent?: string },
  ): Promise<void> {
    await this.withTransaction(async (tx) => {
      const count = await this.sessionsRepo.revokeOthersForUser(userId, currentSessionId, tx);

      await this.auditRepo.insert(
        {
          workspaceId:  null,
          actorUserId:  userId,
          actionType:   'auth.other_sessions_revoked',
          targetType:   'user',
          targetId:     userId as string,
          priorState:   null,
          newState:     null,
          metadata:     {
            revoked_count:     count,
            current_session_id: currentSessionId,
            ip:                meta.ip ?? null,
            user_agent:        meta.userAgent ?? null,
          },
        },
        tx,
      );
    });
  }

  // ──────────────────────────────────────────────────────────────────────────
  // Revoke ALL sessions (including current)
  // ──────────────────────────────────────────────────────────────────────────

  /**
   * Revokes ALL sessions for the user, including the current one.
   * After this call the client must clear its session cookie and redirect
   * to the login page.
   *
   * Writes audit 'auth.all_sessions_revoked' in the same transaction.
   */
  async revokeAllSessions(
    userId: UserId,
    meta: { ip?: string; userAgent?: string },
  ): Promise<void> {
    await this.withTransaction(async (tx) => {
      const count = await this.sessionsRepo.revokeAllForUser(userId, tx);

      await this.auditRepo.insert(
        {
          workspaceId:  null,
          actorUserId:  userId,
          actionType:   'auth.all_sessions_revoked',
          targetType:   'user',
          targetId:     userId as string,
          priorState:   null,
          newState:     null,
          metadata:     {
            revoked_count: count,
            trigger:       'user_explicit',
            ip:            meta.ip ?? null,
            user_agent:    meta.userAgent ?? null,
          },
        },
        tx,
      );
    });
  }
}
