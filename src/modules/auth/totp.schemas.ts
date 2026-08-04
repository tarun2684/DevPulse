/**
 * Zod schemas for Module 14.3 Two-Factor Authentication endpoints.
 *
 * Endpoints:
 *   POST /api/v1/me/2fa/setup                    — initiate enrollment
 *   POST /api/v1/me/2fa/verify                   — confirm pending secret
 *   POST /api/v1/auth/login/2fa                  — complete login with TOTP code
 *   POST /api/v1/auth/login/2fa/recovery         — complete login with recovery code
 *   POST /api/v1/me/2fa/regenerate-recovery-codes — rotate recovery codes
 *   DELETE /api/v1/me/2fa                        — disable 2FA
 *   PATCH /api/v1/workspaces/:id/2fa-enforcement — admin: set enforced roles
 */

import { z } from 'zod';

// ---------------------------------------------------------------------------
// Request schemas
// ---------------------------------------------------------------------------

/**
 * POST /me/2fa/setup — no body required.
 * The server generates the secret; the user just needs to be authenticated.
 */
export const TotpSetupBodySchema = z.object({}).strict();
export type TotpSetupBody = z.infer<typeof TotpSetupBodySchema>;

/**
 * POST /me/2fa/verify — confirm the pending TOTP secret with a live code.
 *
 * @example
 * { "code": "123456" }
 */
export const TotpVerifyBodySchema = z.object({
  /** 6-digit TOTP code from the authenticator app. */
  code: z.string().regex(/^\d{6}$/, 'TOTP code must be exactly 6 digits'),
});
export type TotpVerifyBody = z.infer<typeof TotpVerifyBodySchema>;

/**
 * POST /auth/login/2fa — complete login after password succeeded.
 *
 * @example
 * { "challengeToken": "base64url...", "code": "123456" }
 */
export const LoginTwoFaBodySchema = z.object({
  /** Opaque challenge token returned by POST /auth/login when 2FA is required. */
  challengeToken: z.string().min(1).max(256),
  /** 6-digit TOTP code from the authenticator app. */
  code:           z.string().regex(/^\d{6}$/, 'TOTP code must be exactly 6 digits'),
});
export type LoginTwoFaBody = z.infer<typeof LoginTwoFaBodySchema>;

/**
 * POST /auth/login/2fa/recovery — complete login using a backup recovery code.
 *
 * @example
 * { "challengeToken": "base64url...", "recoveryCode": "ABCDE12345" }
 */
export const LoginRecoveryBodySchema = z.object({
  /** Opaque challenge token returned by POST /auth/login when 2FA is required. */
  challengeToken: z.string().min(1).max(256),
  /**
   * Plain-text recovery code exactly as displayed at 2FA setup (10 uppercase chars).
   * Normalised to uppercase before verification.
   */
  recoveryCode:   z.string().min(8).max(16).transform(s => s.trim().toUpperCase()),
});
export type LoginRecoveryBody = z.infer<typeof LoginRecoveryBodySchema>;

/**
 * POST /me/2fa/regenerate-recovery-codes — rotate recovery codes.
 * Requires password re-authentication as a confirmation step.
 *
 * @example
 * { "password": "Current!Pass1" }
 */
export const RegenerateRecoveryCodesBodySchema = z.object({
  /** Current account password for re-authentication. */
  password: z.string().min(1).max(128),
});
export type RegenerateRecoveryCodesBody = z.infer<typeof RegenerateRecoveryCodesBodySchema>;

/**
 * DELETE /me/2fa — disable 2FA.
 * Requires password re-authentication and is blocked when workspace enforces it.
 *
 * @example
 * { "password": "Current!Pass1" }
 */
export const DisableTwoFaBodySchema = z.object({
  /** Current account password for re-authentication. */
  password: z.string().min(1).max(128),
});
export type DisableTwoFaBody = z.infer<typeof DisableTwoFaBodySchema>;

/**
 * PATCH /workspaces/:id/2fa-enforcement — admin sets enforced role set.
 *
 * @example enable 2FA for admins and managers
 * { "enforceForRoles": ["admin", "manager"] }
 *
 * @example disable enforcement for all roles
 * { "enforceForRoles": [] }
 */
export const TwoFaEnforcementBodySchema = z.object({
  /**
   * Roles that must use 2FA. Only 'admin' and 'manager' are valid — 'developer'
   * is always excluded per PRD §14.3 ("Optional for Developer").
   */
  enforceForRoles: z
    .array(z.enum(['admin', 'manager']))
    .max(2)
    .refine(
      (arr) => new Set(arr).size === arr.length,
      'Duplicate roles are not allowed',
    ),
});
export type TwoFaEnforcementBody = z.infer<typeof TwoFaEnforcementBodySchema>;

// ---------------------------------------------------------------------------
// Response schemas
// ---------------------------------------------------------------------------

/**
 * Response for POST /me/2fa/setup.
 * The QR code URL and plain-text secret are shown ONCE — not stored.
 *
 * @example
 * {
 *   "secret": "JBSWY3DPEHPK3PXP",
 *   "qrCodeUrl": "otpauth://totp/DevPulse:alice%40acme.com?secret=JBSWY3DPEHPK3PXP&issuer=DevPulse...",
 *   "expiresAt": "2026-07-13T10:40:00.000Z"
 * }
 */
export const TotpSetupResponseSchema = z.object({
  /** Base32-encoded TOTP secret. Show to the user once for manual entry. */
  secret:     z.string(),
  /**
   * otpauth:// URI for QR code generation in the frontend.
   * Scan with Google Authenticator or Authy.
   */
  qrCodeUrl:  z.string().url(),
  /** When the pending enrollment expires (10 minutes from now). */
  expiresAt:  z.string().datetime(),
});
export type TotpSetupResponse = z.infer<typeof TotpSetupResponseSchema>;

/**
 * Response for POST /me/2fa/verify.
 * Recovery codes are shown ONCE and cannot be retrieved again.
 *
 * @example
 * {
 *   "recoveryCodes": ["ABCDE12345", "FGHIJ67890", ...10 total...]
 * }
 */
export const TotpVerifyResponseSchema = z.object({
  /**
   * 10 plain-text recovery codes.
   * The user MUST copy or download these before closing the page.
   * They will never be shown again.
   */
  recoveryCodes: z.array(z.string()).length(10),
});
export type TotpVerifyResponse = z.infer<typeof TotpVerifyResponseSchema>;

/**
 * Intermediate login response when 2FA is required.
 * Returned by POST /auth/login when the user has 2FA enabled.
 *
 * @example
 * {
 *   "requires2fa": true,
 *   "challengeToken": "base64url...",
 *   "expiresAt": "2026-07-13T10:35:00.000Z"
 * }
 */
export const LoginChallengeResponseSchema = z.object({
  /** Flag for the client to detect the 2FA step. */
  requires2fa:    z.literal(true),
  /**
   * Opaque token to present to /auth/login/2fa or /auth/login/2fa/recovery.
   * Valid for 5 minutes.
   */
  challengeToken: z.string(),
  /** When the challenge expires (to show a countdown timer in the UI). */
  expiresAt:      z.string().datetime(),
});
export type LoginChallengeResponse = z.infer<typeof LoginChallengeResponseSchema>;

/**
 * Response for POST /me/2fa/regenerate-recovery-codes.
 * Fresh codes shown ONCE.
 *
 * @example
 * { "recoveryCodes": ["ABCDE12345", ...] }
 */
export const RegenerateRecoveryCodesResponseSchema = z.object({
  recoveryCodes: z.array(z.string()).length(10),
});
export type RegenerateRecoveryCodesResponse = z.infer<typeof RegenerateRecoveryCodesResponseSchema>;

/**
 * Response for PATCH /workspaces/:id/2fa-enforcement.
 *
 * @example
 * {
 *   "enforceForRoles": ["admin", "manager"],
 *   "membersNotifiedCount": 3
 * }
 */
export const TwoFaEnforcementResponseSchema = z.object({
  enforceForRoles:       z.array(z.string()),
  /** Number of members who were notified of the new enforcement requirement. */
  membersNotifiedCount:  z.number().int().nonnegative(),
});
export type TwoFaEnforcementResponse = z.infer<typeof TwoFaEnforcementResponseSchema>;
