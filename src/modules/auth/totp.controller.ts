/**
 * TotpController — route handlers for Module 14.3 Two-Factor Authentication.
 *
 * Routes:
 *   POST   /api/v1/me/2fa/setup                     — initiate enrollment
 *   POST   /api/v1/me/2fa/verify                     — confirm pending secret
 *   POST   /api/v1/auth/login/2fa                    — complete login with code
 *   POST   /api/v1/auth/login/2fa/recovery           — complete login with recovery code
 *   POST   /api/v1/me/2fa/regenerate-recovery-codes  — rotate recovery codes (re-auth)
 *   DELETE /api/v1/me/2fa                            — disable 2FA (re-auth + enforcement check)
 *   PATCH  /api/v1/workspaces/:id/2fa-enforcement   — admin: set enforced roles
 *
 * Guards:
 *   - /me/* routes require AuthGuard (valid session cookie).
 *   - /auth/* routes are unauthenticated paths (challenge token is the credential).
 *   - /workspaces/:id/2fa-enforcement requires RbacGuard('admin').
 *
 * Response rules:
 *   - Success always returns { data: ... } shaped by the route's response schema.
 *   - AppError is caught by the shared ErrorHandler middleware.
 *   - Cookie management follows §11.2.1: Set-Cookie only via res.cookie(), never manual header.
 */

import type { Request, Response, NextFunction } from 'express';
import {
  TotpVerifyBodySchema,
  LoginTwoFaBodySchema,
  LoginRecoveryBodySchema,
  RegenerateRecoveryCodesBodySchema,
  DisableTwoFaBodySchema,
  TwoFaEnforcementBodySchema,
}                                               from './totp.schemas.js';
import type { TotpService }                     from './totp.service.js';
import type { UserId, WorkspaceId }            from '../../shared/types/branded.js';
import { SESSION_COOKIE, SESSION_COOKIE_OPTS }  from './session.constants.js';

export class TotpController {
  constructor(private readonly totpService: TotpService) {}

  // ──────────────────────────────────────────────────────────────────────────
  // POST /me/2fa/setup
  // ──────────────────────────────────────────────────────────────────────────

  /**
   * Initiates 2FA enrollment. Returns the TOTP secret and QR code URI.
   * The pending secret expires in 10 minutes if not confirmed via /verify.
   *
   * @example request
   * POST /api/v1/me/2fa/setup
   * Authorization: (session cookie)
   *
   * @example response 200
   * {
   *   "data": {
   *     "secret": "JBSWY3DPEHPK3PXP",
   *     "qrCodeUrl": "otpauth://totp/DevPulse:alice@acme.com?secret=...",
   *     "expiresAt": "2026-07-13T10:40:00.000Z"
   *   }
   * }
   */
  setupTwoFa = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const userId = req.session!.userId as UserId;
      const result = await this.totpService.setupTwoFa(userId);
      res.status(200).json({ data: result });
    } catch (err) {
      next(err);
    }
  };

  // ──────────────────────────────────────────────────────────────────────────
  // POST /me/2fa/verify
  // ──────────────────────────────────────────────────────────────────────────

  /**
   * Confirms the pending TOTP secret with a live authenticator code.
   * On success, promotes the pending secret and returns 10 recovery codes (shown ONCE).
   *
   * @example request
   * POST /api/v1/me/2fa/verify
   * { "code": "123456" }
   *
   * @example response 200
   * { "data": { "recoveryCodes": ["ABCDE12345", ...] } }
   */
  verifyAndEnable = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const userId = req.session!.userId as UserId;
      const body   = TotpVerifyBodySchema.parse(req.body);
      const result = await this.totpService.verifyAndEnable(userId, body.code);
      res.status(200).json({ data: result });
    } catch (err) {
      next(err);
    }
  };

  // ──────────────────────────────────────────────────────────────────────────
  // POST /auth/login/2fa
  // ──────────────────────────────────────────────────────────────────────────

  /**
   * Completes the login flow when 2FA is required.
   * The challengeToken was issued by POST /auth/login when the password was correct
   * but the user has 2FA enabled.
   *
   * On success, sets the session cookie.
   *
   * @example request
   * POST /api/v1/auth/login/2fa
   * { "challengeToken": "base64url...", "code": "123456" }
   *
   * @example response 200
   * { "data": { "user": { ... } } }
   * Set-Cookie: devpulse_session=<token>; HttpOnly; Secure; SameSite=Lax
   */
  loginWithCode = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const body   = LoginTwoFaBodySchema.parse(req.body);
      const result = await this.totpService.loginWithCode(
        body.challengeToken,
        body.code,
        {
          ip:        req.ip,
          userAgent: req.headers['user-agent'],
        },
      );

      res.cookie(SESSION_COOKIE, result.session_token, SESSION_COOKIE_OPTS);
      // Remove raw token from API response — client reads from cookie
      const { session_token: _dropped, ...safe } = result;
      res.status(200).json({ data: safe });
    } catch (err) {
      next(err);
    }
  };

  // ──────────────────────────────────────────────────────────────────────────
  // POST /auth/login/2fa/recovery
  // ──────────────────────────────────────────────────────────────────────────

  /**
   * Completes the login flow using a backup recovery code.
   * On success, rotates ALL existing recovery codes and returns fresh ones.
   *
   * @example request
   * POST /api/v1/auth/login/2fa/recovery
   * { "challengeToken": "base64url...", "recoveryCode": "ABCDE12345" }
   *
   * @example response 200
   * { "data": { "user": { ... }, "newRecoveryCodes": ["XYZ...", ...] } }
   */
  loginWithRecovery = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const body   = LoginRecoveryBodySchema.parse(req.body);
      const result = await this.totpService.loginWithRecovery(
        body.challengeToken,
        body.recoveryCode,
        {
          ip:        req.ip,
          userAgent: req.headers['user-agent'],
        },
      );

      res.cookie(SESSION_COOKIE, result.auth.session_token, SESSION_COOKIE_OPTS);
      const { session_token: _dropped, ...safeUser } = result.auth;
      res.status(200).json({
        data: {
          ...safeUser,
          newRecoveryCodes: result.newRecoveryCodes,
        },
      });
    } catch (err) {
      next(err);
    }
  };

  // ──────────────────────────────────────────────────────────────────────────
  // POST /me/2fa/regenerate-recovery-codes
  // ──────────────────────────────────────────────────────────────────────────

  /**
   * Rotates recovery codes on user request (requires password re-auth).
   * All existing codes are invalidated; 10 fresh codes are returned ONCE.
   *
   * @example request
   * POST /api/v1/me/2fa/regenerate-recovery-codes
   * { "password": "Current!Pass1" }
   *
   * @example response 200
   * { "data": { "recoveryCodes": ["...", ...] } }
   */
  regenerateRecovery = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const userId = req.session!.userId as UserId;
      const body   = RegenerateRecoveryCodesBodySchema.parse(req.body);
      const result = await this.totpService.regenerateRecovery(userId, body.password);
      res.status(200).json({ data: result });
    } catch (err) {
      next(err);
    }
  };

  // ──────────────────────────────────────────────────────────────────────────
  // DELETE /me/2fa
  // ──────────────────────────────────────────────────────────────────────────

  /**
   * Disables 2FA for the authenticated user.
   * Blocked when any workspace the user belongs to enforces 2FA for their role.
   * Requires password re-authentication.
   *
   * @example request
   * DELETE /api/v1/me/2fa
   * { "password": "Current!Pass1" }
   *
   * @example response 204
   * (empty body)
   */
  disableTwoFa = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const userId = req.session!.userId as UserId;
      const body   = DisableTwoFaBodySchema.parse(req.body);
      await this.totpService.disableTwoFa(userId, body.password);
      res.status(204).end();
    } catch (err) {
      next(err);
    }
  };

  // ──────────────────────────────────────────────────────────────────────────
  // PATCH /workspaces/:id/2fa-enforcement
  // ──────────────────────────────────────────────────────────────────────────

  /**
   * Sets the 2FA enforcement role set for the workspace.
   * Only 'admin' and 'manager' are valid; 'developer' is always excluded.
   * Affected members without 2FA receive a grace period notification.
   *
   * RBAC: admin only (enforced by RbacGuard middleware at the router level).
   *
   * @example request
   * PATCH /api/v1/workspaces/ws_123/2fa-enforcement
   * { "enforceForRoles": ["admin", "manager"] }
   *
   * @example response 200
   * { "data": { "enforceForRoles": ["admin", "manager"], "membersNotifiedCount": 3 } }
   */
  setEnforcement = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const workspaceId = req.params['id']!;
      const actorUserId = req.session!.userId as UserId;
      const body        = TwoFaEnforcementBodySchema.parse(req.body);
      const result      = await this.totpService.setEnforcement(
        workspaceId as WorkspaceId,
        actorUserId,
        body.enforceForRoles,
      );
      res.status(200).json({ data: result });
    } catch (err) {
      next(err);
    }
  };
}
