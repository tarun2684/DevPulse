/**
 * auth-methods.controller.ts — Module 14.1 additional auth route handlers.
 *
 * Route map (all under /api/v1):
 *   POST  /auth/magic-link/request       requestMagicLink
 *   POST  /auth/magic-link/consume       consumeMagicLink
 *   POST  /auth/password-reset/request   requestPasswordReset
 *   POST  /auth/password-reset/consume   consumePasswordReset
 *   GET   /auth/sso/google/start         ssoGoogleStart
 *   GET   /auth/sso/google/callback      ssoGoogleCallback
 *
 * Access control: all routes are public (unauthenticated).
 *
 * Rate limiting is enforced BEFORE these handlers via AuthRateLimiter middleware.
 * The middleware checks the limit; if exceeded, it returns 429 before calling
 * the handler — the handlers themselves trust the middleware has allowed the call.
 *
 * Rules §11.3.3 — requestMagicLink and requestPasswordReset always return 200
 *                 regardless of email existence.
 * Rules §8.3.1  — all request data validated with Zod at this boundary.
 */

import { z }                              from 'zod';
import { AppError, buildErrorEnvelope }   from '../../shared/errors/codes.js';
import type { Request, Response }         from '../http/types.js';
import type { MagicLinkService }          from './magic-link.service.js';
import type { PasswordResetService }      from './password-reset.service.js';
import type { SsoGoogleService }          from './sso-google.service.js';
import {
  MagicLinkRequestBodySchema,
  MagicLinkConsumeBodySchema,
  PasswordResetRequestBodySchema,
  PasswordResetConsumeBodySchema,
  SsoGoogleStartQuerySchema,
  SsoGoogleCallbackQuerySchema,
  PASSWORD_POLICY,
}                                         from './auth.schemas.js';

// ---------------------------------------------------------------------------
// Cookie helper (kept private — matches auth.controller.ts convention)
// ---------------------------------------------------------------------------

const SESSION_COOKIE = 'devpulse_session';

function setSessionCookie(res: Response, rawToken: string, rememberMe: boolean): void {
  res.cookie(SESSION_COOKIE, rawToken, {
    httpOnly: true,
    sameSite: 'strict',
    secure:   process.env['NODE_ENV'] !== 'development',
    maxAge:   rememberMe
      ? 30 * 24 * 60 * 60 * 1000  // 30 days (remember me)
      :  7 * 24 * 60 * 60 * 1000, // 7 days (default)
  });
}

// ---------------------------------------------------------------------------
// GET /auth/password-policy
// Auth: public (no session required — needed by login and registration forms)
// ---------------------------------------------------------------------------

/**
 * @openapi GET /api/v1/auth/password-policy
 * Returns the current password policy as a JSON object.
 * Public endpoint — no authentication required.
 * Intended for frontend registration and change-password forms to render
 * matching help text without hardcoding policy constants client-side.
 *
 * @example response
 * {
 *   "minLength": 8,
 *   "maxLength": 128,
 *   "requiresUppercase": true,
 *   "requiresDigit": true,
 *   "requiresSpecialChar": true,
 *   "disallowLastN": 5,
 *   "resetLinkExpiryMinutes": 60,
 *   "magicLinkExpiryMinutes": 15
 * }
 */
export function getPasswordPolicy(
  _req: Request,
  res:  Response,
): void {
  res.status(200).json(PASSWORD_POLICY);
}

// ---------------------------------------------------------------------------
// POST /auth/magic-link/request
// Auth: public
// Rate: 5/hour/IP + 5/hour/email (middleware enforced)
// ---------------------------------------------------------------------------

/**
 * @openapi POST /api/v1/auth/magic-link/request
 * Sends a passwordless magic link to the given email address.
 * Always returns 200 — never reveals whether the email is registered.
 * The link expires after 15 minutes.
 * Rate limited: 5 requests per hour per IP, 5 per hour per email.
 *
 * @example
 * { "email": "alice@acme.com" }
 */
export async function requestMagicLink(
  req: Request,
  res: Response,
  service: MagicLinkService,
): Promise<void> {
  const body = MagicLinkRequestBodySchema.parse(req.body);
  const meta = {
    ip:        req.ip ?? req.socket?.remoteAddress,
    userAgent: req.headers?.['user-agent'],
  };

  await service.requestMagicLink(body.email, meta);

  res.status(200).json({
    message: 'If an account exists for this email, a magic link has been sent.',
  });
}

// ---------------------------------------------------------------------------
// POST /auth/magic-link/consume
// Auth: public
// Rate: 10/minute/IP (middleware enforced)
// ---------------------------------------------------------------------------

/**
 * @openapi POST /api/v1/auth/magic-link/consume
 * Consumes a magic link token and creates an authenticated session.
 * Returns 410 MAGIC_LINK_USED if the token was already consumed.
 * Returns 410 MAGIC_LINK_EXPIRED if the token has expired.
 * Returns 400 MAGIC_LINK_INVALID if the token is not recognised.
 *
 * @example
 * { "token": "abc123...", "remember_me": false }
 */
export async function consumeMagicLink(
  req: Request,
  res: Response,
  service: MagicLinkService,
): Promise<void> {
  const body = MagicLinkConsumeBodySchema.parse(req.body);
  const meta = {
    ip:        req.ip ?? req.socket?.remoteAddress,
    userAgent: req.headers?.['user-agent'],
  };

  const result = await service.consumeMagicLink(body.token, body.remember_me, meta);

  setSessionCookie(res, result.session_token, body.remember_me);
  res.status(200).json(result);
}

// ---------------------------------------------------------------------------
// POST /auth/password-reset/request
// Auth: public
// Rate: 5/hour/IP (middleware enforced)
// ---------------------------------------------------------------------------

/**
 * @openapi POST /api/v1/auth/password-reset/request
 * Sends a password reset email.
 * Always returns 200 — never reveals whether the email is registered.
 * The token expires after 60 minutes.
 * Rate limited: 5 requests per hour per IP.
 *
 * @example
 * { "email": "alice@acme.com" }
 */
export async function requestPasswordReset(
  req: Request,
  res: Response,
  service: PasswordResetService,
): Promise<void> {
  const body = PasswordResetRequestBodySchema.parse(req.body);
  const meta = {
    ip:        req.ip ?? req.socket?.remoteAddress,
    userAgent: req.headers?.['user-agent'],
  };

  await service.requestReset(body.email, meta);

  res.status(200).json({
    message: 'If an account exists for this email, a password reset link has been sent.',
  });
}

// ---------------------------------------------------------------------------
// POST /auth/password-reset/consume
// Auth: public
// Rate: 10/minute/IP (middleware enforced)
// ---------------------------------------------------------------------------

/**
 * @openapi POST /api/v1/auth/password-reset/consume
 * Consumes a password reset token and sets a new password.
 * ALL existing sessions for the user are revoked on success.
 * Returns 410 PASSWORD_RESET_USED if the token was already consumed.
 * Returns 410 PASSWORD_RESET_EXPIRED if the token has expired.
 * Returns 400 PASSWORD_RESET_INVALID if the token is not recognised.
 *
 * @example
 * { "token": "abc123...", "new_password": "New!Pass1" }
 */
export async function consumePasswordReset(
  req: Request,
  res: Response,
  service: PasswordResetService,
): Promise<void> {
  const body = PasswordResetConsumeBodySchema.parse(req.body);
  const meta = {
    ip:        req.ip ?? req.socket?.remoteAddress,
    userAgent: req.headers?.['user-agent'],
  };

  await service.consumeReset(body.token, body.new_password, meta);

  res.status(204).end();
}

// ---------------------------------------------------------------------------
// GET /auth/sso/google/start
// Auth: public
// ---------------------------------------------------------------------------

/**
 * @openapi GET /api/v1/auth/sso/google/start
 * Initiates Google OAuth2 + PKCE flow.
 * Stores PKCE code_verifier + CSRF state server-side, redirects browser
 * to Google's authorization endpoint.
 *
 * @example
 * GET /api/v1/auth/sso/google/start?redirect_uri=https%3A%2F%2Fapp.devpulse.io%2Fcallback
 */
export async function ssoGoogleStart(
  req: Request,
  res: Response,
  service: SsoGoogleService,
  googleClientId: string,
): Promise<void> {
  const query = SsoGoogleStartQuerySchema.parse(req.query);

  const { redirectUrl } = await service.startFlow(query.redirect_uri, googleClientId);

  res.redirect(302, redirectUrl);
}

// ---------------------------------------------------------------------------
// GET /auth/sso/google/callback
// Auth: public (Google redirects here)
// ---------------------------------------------------------------------------

/**
 * @openapi GET /api/v1/auth/sso/google/callback
 * Handles Google OAuth callback.
 * Validates CSRF state, exchanges code for tokens (with PKCE), fetches
 * user info, provisions account if new, creates session.
 *
 * On user-denied access (Google sends ?error=access_denied):
 *   Redirects to the frontend login page with ?error=sso_denied.
 *
 * @example Google success callback
 * GET /callback?code=4%2F0AX...&state=random-csrf-token
 *
 * @example Google user denied
 * GET /callback?error=access_denied&state=random-csrf-token
 */
export async function ssoGoogleCallback(
  req: Request,
  res: Response,
  service: SsoGoogleService,
  frontendLoginUrl: string,
): Promise<void> {
  const query = SsoGoogleCallbackQuerySchema.parse(req.query);

  // User denied OAuth consent on Google's side
  if ('error' in query) {
    res.redirect(302, `${frontendLoginUrl}?error=sso_denied`);
    return;
  }

  const meta = {
    ip:        req.ip ?? req.socket?.remoteAddress,
    userAgent: req.headers?.['user-agent'],
  };

  const result = await service.handleCallback(
    query.code,
    query.state,
    req.headers?.['referer'] ?? frontendLoginUrl,
    meta,
  );

  setSessionCookie(res, result.session_token, false);
  res.status(200).json(result);
}

// ---------------------------------------------------------------------------
// Error handler (for use in route registration alongside the main auth handler)
// ---------------------------------------------------------------------------

export function authMethodsErrorHandler(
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
