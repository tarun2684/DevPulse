/**
 * Auth and profile controller — route handlers for PRD Module 1.2.
 *
 * Route map (all under /api/v1):
 *   POST   /auth/register                  register
 *   POST   /auth/login                     login
 *   POST   /auth/logout                    logout
 *   GET    /auth/sso/google/start          ssoGoogleStart   (stub — Module 14)
 *   GET    /auth/sso/google/callback       ssoGoogleCallback (stub — Module 14)
 *   GET    /auth/me                        getMe
 *   PATCH  /users/me                       updateProfile
 *   PATCH  /users/me/password              changePassword
 *
 * Access control:
 *   Public:        register, login, sso/*
 *   Authenticated: all others (AuthGuard enforced at route registration)
 *
 * No ConsentGuard — users always access their own profile in full.
 *
 * Rules §8.3.1 — every request validated with Zod at this boundary.
 * Rules §11.3.3 — login never reveals email existence (generic error).
 * Rules §3.11   — no console.log.
 */

import { z }                              from 'zod';
import { AppError, buildErrorEnvelope }   from '../../shared/errors/codes.js';
import { SessionsRepository }             from './sessions.repository.js';
import type { Request, Response }         from '../http/types.js';
import type { AuthService }               from './auth.service.js';
import type { UserId }                    from '../../shared/types/branded.js';
import {
  RegisterBodySchema,
  LoginBodySchema,
  UpdateProfileBodySchema,
  ChangePasswordBodySchema,
} from './auth.schemas.js';

// ---------------------------------------------------------------------------
// Helpers — cookie and token extraction
// ---------------------------------------------------------------------------

const SESSION_COOKIE = 'devpulse_session';

function extractRawToken(req: Request): string | null {
  // Web: httpOnly cookie
  const cookie: string | undefined = req.cookies?.[SESSION_COOKIE];
  if (cookie) return cookie;
  // Mobile / API: Authorization: Bearer <token>
  const auth = req.headers?.authorization;
  if (auth?.startsWith('Bearer ')) return auth.slice(7);
  return null;
}

function setSessionCookie(res: Response, rawToken: string, rememberMe: boolean): void {
  res.cookie(SESSION_COOKIE, rawToken, {
    httpOnly:  true,
    sameSite:  'strict',
    secure:    process.env['NODE_ENV'] !== 'development',
    maxAge:    rememberMe
      ? 30 * 24 * 60 * 60 * 1000  // 30 days
      :  7 * 24 * 60 * 60 * 1000, // 7 days
  });
}

function clearSessionCookie(res: Response): void {
  res.clearCookie(SESSION_COOKIE, { httpOnly: true, sameSite: 'strict', secure: true });
}

// ---------------------------------------------------------------------------
// POST /auth/register
// Auth: public
// ---------------------------------------------------------------------------

/**
 * @openapi POST /api/v1/auth/register
 * Creates a new user account using email and password.
 * The authenticated session is returned immediately — no separate login step.
 * Sets httpOnly session cookie for web clients; also returns raw token for mobile.
 *
 * @example email + password, with all optional fields
 * {
 *   "email": "admin@acme.com",
 *   "full_name": "Alice Nguyen",
 *   "password": "Secur3!Pass",
 *   "role_label": "Engineering Manager",
 *   "notification_prefs": {
 *     "channels": ["email", "in_app"],
 *     "quiet_hours_enabled": false,
 *     "frequency": "immediate"
 *   },
 *   "remember_me": false
 * }
 */
export async function register(
  req: Request,
  res: Response,
  service: AuthService,
): Promise<void> {
  const body = RegisterBodySchema.parse(req.body);
  const meta = {
    ip:        req.ip ?? req.socket?.remoteAddress,
    userAgent: req.headers?.['user-agent'],
  };

  const result = await service.register(body, meta);

  setSessionCookie(res, result.session_token, body.remember_me ?? false);
  res.status(201).json(result);
}

// ---------------------------------------------------------------------------
// POST /auth/login
// Auth: public
// ---------------------------------------------------------------------------

/**
 * @openapi POST /api/v1/auth/login
 * Authenticates with email and password.
 * Returns 401 INVALID_CREDENTIALS on failure — never reveals whether the
 * email is registered (Rules §11.3.3).
 *
 * @example
 * { "email": "admin@acme.com", "password": "Secur3!Pass", "remember_me": false }
 */
export async function login(
  req: Request,
  res: Response,
  service: AuthService,
): Promise<void> {
  const body = LoginBodySchema.parse(req.body);
  const meta = {
    ip:        req.ip ?? req.socket?.remoteAddress,
    userAgent: req.headers?.['user-agent'],
  };

  const result = await service.login(body, meta);

  setSessionCookie(res, result.session_token, body.remember_me ?? false);
  res.status(200).json(result);
}

// ---------------------------------------------------------------------------
// POST /auth/logout
// Auth: authenticated
// ---------------------------------------------------------------------------

/**
 * @openapi POST /api/v1/auth/logout
 * Revokes the current session and clears the session cookie.
 * Idempotent — returns 204 even if the session was already revoked.
 */
export async function logout(
  req: Request,
  res: Response,
  service: AuthService,
): Promise<void> {
  const userId    = req.user.userId as UserId;
  const sessionId = req.user.sessionId;

  await service.logout(sessionId, userId);

  clearSessionCookie(res);
  res.status(204).end();
}

// ---------------------------------------------------------------------------
// GET /auth/sso/google/start  (stub — Module 14)
// ---------------------------------------------------------------------------

/**
 * @openapi GET /api/v1/auth/sso/google/start
 * Initiates Google OAuth flow.
 * Full implementation in Module 14.  Returns 501 until then.
 */
export async function ssoGoogleStart(
  _req: Request,
  res: Response,
): Promise<void> {
  res.status(501).json({
    error: {
      code:          'NOT_IMPLEMENTED',
      message:       'Google SSO is not yet available. Use email+password registration.',
      correlationId: 'stub',
    },
  });
}

/**
 * @openapi GET /api/v1/auth/sso/google/callback
 * Handles Google OAuth callback.
 * Full implementation in Module 14.  Returns 501 until then.
 */
export async function ssoGoogleCallback(
  _req: Request,
  res: Response,
): Promise<void> {
  res.status(501).json({
    error: {
      code:          'NOT_IMPLEMENTED',
      message:       'Google SSO callback is not yet configured.',
      correlationId: 'stub',
    },
  });
}

// ---------------------------------------------------------------------------
// GET /auth/me
// Auth: authenticated
// ---------------------------------------------------------------------------

/**
 * @openapi GET /api/v1/auth/me
 * Returns the authenticated user's full profile and all active workspace
 * memberships.  No additional round-trip needed after login.
 */
export async function getMe(
  req: Request,
  res: Response,
  service: AuthService,
): Promise<void> {
  const userId = req.user.userId as UserId;
  const profile = await service.getProfile(userId);
  res.status(200).json(profile);
}

// ---------------------------------------------------------------------------
// PATCH /users/me
// Auth: authenticated
// ---------------------------------------------------------------------------

/**
 * @openapi PATCH /api/v1/users/me
 * Updates the authenticated user's own profile.
 * All fields optional.  Email is NOT updatable here.
 * Pass `role_label: null` to clear the field.
 *
 * @example rename
 * { "full_name": "Alice Chen" }
 *
 * @example clear role label + change channels
 * { "role_label": null, "notification_prefs": { "channels": ["email"] } }
 */
export async function updateProfile(
  req: Request,
  res: Response,
  service: AuthService,
): Promise<void> {
  const userId = req.user.userId as UserId;
  const body   = UpdateProfileBodySchema.parse(req.body);

  const updated = await service.updateProfile(userId, body);
  res.status(200).json(updated);
}

// ---------------------------------------------------------------------------
// PATCH /users/me/password
// Auth: authenticated
// ---------------------------------------------------------------------------

/**
 * @openapi PATCH /api/v1/users/me/password
 * Changes the authenticated user's password.
 *
 * `current_password` is required for accounts that already have a password.
 * For SSO-only accounts (has_password = false), omit current_password —
 * this sets a password for the first time.
 *
 * Returns 409 PASSWORD_REUSE_DENIED if the new password matches one of the
 * last 5 stored hashes (Rules §11.3.2).
 *
 * @example change existing password
 * { "current_password": "OldP@ss1", "new_password": "NewP@ss2" }
 *
 * @example SSO user setting first password
 * { "new_password": "My!First1" }
 */
export async function changePassword(
  req: Request,
  res: Response,
  service: AuthService,
): Promise<void> {
  const userId = req.user.userId as UserId;
  const body   = ChangePasswordBodySchema.parse(req.body);

  await service.changePassword(userId, body);
  res.status(204).end();
}

// ---------------------------------------------------------------------------
// Global error handler (register once on the framework)
// ---------------------------------------------------------------------------

export function authErrorHandler(
  err: unknown,
  req: Request,
  res: Response,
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
