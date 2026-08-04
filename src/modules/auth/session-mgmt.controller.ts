/**
 * session-mgmt.controller.ts — Module 14.4 Session Management route handlers.
 *
 * Route map (all under /api/v1, all require AuthGuard):
 *   GET    /me/sessions           listSessions
 *   DELETE /me/sessions/:id       revokeSession
 *   DELETE /me/sessions/others    revokeOtherSessions
 *   DELETE /me/sessions/all       revokeAllSessions
 *
 * RBAC: self-only. A user can only list or revoke their own sessions.
 * No ConsentGuard — users always access their own session data in full.
 *
 * Note on route order: /me/sessions/others and /me/sessions/all MUST be
 * registered BEFORE /me/sessions/:id so Express does not treat 'others'/'all'
 * as a UUID path param.
 *
 * Rules §4.7.1 — audit written in the same transaction as revocation.
 * Rules §8.3.1 — Zod validation at the boundary.
 * Rules §11.3.4 — raw token never returned or logged.
 */

import { z }                                from 'zod';
import { AppError, buildErrorEnvelope }     from '../../shared/errors/codes.js';
import type { Request, Response }           from '../http/types.js';
import type { SessionMgmtService }          from './session-mgmt.service.js';
import type { UserId }                      from '../../shared/types/branded.js';

const SESSION_COOKIE = 'devpulse_session';

// ---------------------------------------------------------------------------
// Helpers — extract context attached by AuthGuard
// ---------------------------------------------------------------------------

/** AuthGuard attaches these to the request before calling the handler. */
interface AuthenticatedRequest extends Request {
  userId:    UserId;
  sessionId: string;
}

function assertAuth(req: Request): asserts req is AuthenticatedRequest {
  if (!(req as AuthenticatedRequest).userId) {
    throw new AppError('UNAUTHENTICATED');
  }
}

// ---------------------------------------------------------------------------
// GET /me/sessions
// Auth: sessionCookie
// RBAC: self
// ---------------------------------------------------------------------------

/**
 * @openapi GET /api/v1/me/sessions
 * Lists all active sessions for the authenticated user.
 * Results sorted by lastActive DESC. The current session is flagged isCurrent=true.
 * IP addresses are masked (last two octets replaced with *) before returning.
 *
 * @example response
 * {
 *   "sessions": [
 *     {
 *       "id": "550e8400-e29b-41d4-a716-446655440000",
 *       "deviceLabel": null,
 *       "parsedPlatform": "web",
 *       "parsedLocation": null,
 *       "ip": "192.168.*.*",
 *       "userAgent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)...",
 *       "createdAt": "2026-07-01T09:00:00.000Z",
 *       "lastActive": "2026-07-13T10:30:00.000Z",
 *       "expiresAt": "2026-07-20T09:00:00.000Z",
 *       "isCurrent": true
 *     }
 *   ]
 * }
 */
export async function listSessions(
  req:     Request,
  res:     Response,
  service: SessionMgmtService,
): Promise<void> {
  assertAuth(req);
  const result = await service.listSessions(req.userId, req.sessionId);
  res.status(200).json(result);
}

// ---------------------------------------------------------------------------
// DELETE /me/sessions/:id
// Auth: sessionCookie
// RBAC: self
// ---------------------------------------------------------------------------

const RevokeSessionParamsSchema = z.object({
  id: z.string().uuid(),
});

/**
 * @openapi DELETE /api/v1/me/sessions/{id}
 * Revokes a specific session by UUID.
 * If the revoked session is the current session (isCurrent=true), the response
 * clears the session cookie so the client is immediately logged out.
 *
 * Returns 404 when the session does not exist or is not owned by the caller.
 *
 * @example revoke another device
 * DELETE /api/v1/me/sessions/550e8400-e29b-41d4-a716-446655440001
 * → 204 No Content
 *
 * @example revoke own current session (self-logout)
 * DELETE /api/v1/me/sessions/550e8400-e29b-41d4-a716-446655440000
 * → 204 No Content + Set-Cookie: devpulse_session=; Max-Age=0
 */
export async function revokeSession(
  req:     Request,
  res:     Response,
  service: SessionMgmtService,
): Promise<void> {
  assertAuth(req);
  const { id } = RevokeSessionParamsSchema.parse(req.params);

  const { clearedCurrentSession } = await service.revokeSession(
    req.userId,
    id,
    req.sessionId,
    {
      ip:        req.ip ?? req.socket?.remoteAddress,
      userAgent: req.headers?.['user-agent'],
    },
  );

  if (clearedCurrentSession) {
    res.clearCookie(SESSION_COOKIE, { httpOnly: true, sameSite: 'strict' });
  }

  res.status(204).end();
}

// ---------------------------------------------------------------------------
// DELETE /me/sessions/others
// Auth: sessionCookie
// RBAC: self
// ---------------------------------------------------------------------------

/**
 * @openapi DELETE /api/v1/me/sessions/others
 * Revokes all sessions except the current one.
 * Use to sign out all other devices while keeping the current session alive.
 *
 * Always returns 204, even when there were no other sessions to revoke.
 */
export async function revokeOtherSessions(
  req:     Request,
  res:     Response,
  service: SessionMgmtService,
): Promise<void> {
  assertAuth(req);

  await service.revokeOtherSessions(
    req.userId,
    req.sessionId,
    {
      ip:        req.ip ?? req.socket?.remoteAddress,
      userAgent: req.headers?.['user-agent'],
    },
  );

  res.status(204).end();
}

// ---------------------------------------------------------------------------
// DELETE /me/sessions/all
// Auth: sessionCookie
// RBAC: self
// ---------------------------------------------------------------------------

/**
 * @openapi DELETE /api/v1/me/sessions/all
 * Revokes ALL sessions including the current one.
 * After this call the client must clear its cookie and redirect to login.
 * The response clears the session cookie.
 *
 * Always returns 204.
 */
export async function revokeAllSessions(
  req:     Request,
  res:     Response,
  service: SessionMgmtService,
): Promise<void> {
  assertAuth(req);

  await service.revokeAllSessions(req.userId, {
    ip:        req.ip ?? req.socket?.remoteAddress,
    userAgent: req.headers?.['user-agent'],
  });

  res.clearCookie(SESSION_COOKIE, { httpOnly: true, sameSite: 'strict' });
  res.status(204).end();
}

// ---------------------------------------------------------------------------
// Error handler
// ---------------------------------------------------------------------------

export function sessionMgmtErrorHandler(
  err:  unknown,
  req:  Request,
  res:  Response,
): void {
  const correlationId = (req.headers?.['x-correlation-id'] as string) ?? 'unknown';

  if (err instanceof AppError) {
    res.status(err.status).json(buildErrorEnvelope(err, correlationId));
    return;
  }
  if (err instanceof z.ZodError) {
    const appErr = new AppError('VALIDATION_ERROR', { issues: err.issues });
    res.status(400).json(buildErrorEnvelope(appErr, correlationId));
    return;
  }
  const appErr = new AppError('INTERNAL_ERROR');
  res.status(500).json(buildErrorEnvelope(appErr, correlationId));
}
