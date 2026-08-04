/**
 * Zod schemas for the auth and user-profile module (PRD §1.2, §14).
 *
 * These schemas are the single source of validation truth and are shared with
 * the web client via the monorepo's shared-types package (Rules §8.3.1).
 *
 * Password policy constants are co-located here so the client can surface
 * inline validation without a round-trip.
 */

import { z } from 'zod';

// ---------------------------------------------------------------------------
// Password policy (kept in sync with src/shared/utils/password.ts)
// ---------------------------------------------------------------------------

export const PASSWORD_MIN_LENGTH = 8;
export const PASSWORD_MAX_LENGTH = 128;

/**
 * Zod refinement that enforces the DevPulse password policy.
 * Returns the password string unchanged on success; adds an issue on failure.
 * Used in both registration and password-change schemas.
 */
export const PasswordFieldSchema = z
  .string()
  .min(PASSWORD_MIN_LENGTH)
  .max(PASSWORD_MAX_LENGTH)
  .superRefine((val, ctx) => {
    if (!/[A-Z]/.test(val)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Must contain at least 1 uppercase letter.' });
    }
    if (!/[0-9]/.test(val)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Must contain at least 1 digit.' });
    }
    if (!/[^A-Za-z0-9]/.test(val)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Must contain at least 1 special character.' });
    }
  });

// ---------------------------------------------------------------------------
// Notification preferences sub-schema
// ---------------------------------------------------------------------------

/**
 * Structure of users.notification_prefs JSONB column.
 * Defaults match the DB column DEFAULT so parsing stored values always works.
 *
 * Module 10 adds a per-type `notification_preferences` table.  This object
 * acts as the workspace-level default that Module 10 inherits from.
 *
 * @example
 * {
 *   "channels": ["email", "in_app"],
 *   "quiet_hours_enabled": false,
 *   "quiet_hours_start": "22:00",
 *   "quiet_hours_end": "07:00",
 *   "frequency": "immediate"
 * }
 */
export const NotificationPrefsSchema = z.object({
  /**
   * Delivery channels. Must contain at least one.
   * @example ["email", "in_app"]
   */
  channels: z
    .array(z.enum(['email', 'in_app']))
    .min(1)
    .default(['email', 'in_app']),

  /**
   * When true, non-critical notifications are suppressed outside
   * quiet_hours_start – quiet_hours_end.
   */
  quiet_hours_enabled: z.boolean().default(false),

  /**
   * Start of quiet hours in HH:MM format (workspace local time).
   * Required when quiet_hours_enabled = true.
   */
  quiet_hours_start: z
    .string()
    .regex(/^\d{2}:\d{2}$/, 'Must be HH:MM')
    .nullable()
    .default(null),

  /**
   * End of quiet hours in HH:MM format.
   */
  quiet_hours_end: z
    .string()
    .regex(/^\d{2}:\d{2}$/, 'Must be HH:MM')
    .nullable()
    .default(null),

  /**
   * Delivery timing for non-critical notifications.
   * 'immediate' — send as they occur.
   * 'batched'   — collect into one daily digest.
   */
  frequency: z.enum(['immediate', 'batched']).default('immediate'),
}).refine(
  (v) => !v.quiet_hours_enabled || (v.quiet_hours_start !== null && v.quiet_hours_end !== null),
  { message: 'quiet_hours_start and quiet_hours_end are required when quiet_hours_enabled is true.' },
);

export type NotificationPrefs = z.infer<typeof NotificationPrefsSchema>;

// ---------------------------------------------------------------------------
// POST /auth/register
// ---------------------------------------------------------------------------

/**
 * Registration body.  Supports email+password registration.
 * Google SSO registration is handled separately via OAuth flow (Module 14).
 *
 * @example email+password with all fields
 * {
 *   "email": "admin@acme.com",
 *   "full_name": "Alice Nguyen",
 *   "password": "Secur3!Pass",
 *   "role_label": "Engineering Manager",
 *   "notification_prefs": { "channels": ["email"] }
 * }
 *
 * @example minimal — just name, email, password
 * { "email": "admin@acme.com", "full_name": "Bob Smith", "password": "P@ssw0rd1" }
 */
export const RegisterBodySchema = z.object({
  /**
   * Work email.  Stored case-insensitively (CITEXT).
   * Must not already be registered (409 EMAIL_ALREADY_REGISTERED on conflict).
   */
  email: z.string().email().max(254).trim().toLowerCase(),

  /**
   * Full display name shown in reports and notifications.
   */
  full_name: z.string().min(1).max(255).trim(),

  /**
   * Initial password.  Validated against the password policy.
   * Optional only when registering via SSO — not accepted in this endpoint.
   */
  password: PasswordFieldSchema,

  /**
   * Optional free-text job title, e.g. "Engineering Manager".
   * Distinct from the system role (admin / manager / developer).
   */
  role_label: z.string().min(1).max(100).trim().optional(),

  /**
   * Optional baseline notification preferences.
   * Defaults to: both channels, no quiet hours, immediate frequency.
   */
  notification_prefs: NotificationPrefsSchema.optional(),

  /**
   * When true, the session expires in 30 days instead of 7.
   * (PRD §14.1 "Remember me option")
   */
  remember_me: z.boolean().optional().default(false),
});

export type RegisterBody = z.infer<typeof RegisterBodySchema>;

// ---------------------------------------------------------------------------
// POST /auth/login
// ---------------------------------------------------------------------------

/**
 * @example
 * { "email": "admin@acme.com", "password": "Secur3!Pass", "remember_me": true }
 */
export const LoginBodySchema = z.object({
  email:       z.string().email().max(254).trim().toLowerCase(),
  password:    z.string().min(1).max(PASSWORD_MAX_LENGTH),
  remember_me: z.boolean().optional().default(false),
});

export type LoginBody = z.infer<typeof LoginBodySchema>;

// ---------------------------------------------------------------------------
// PATCH /users/me  — profile update
// ---------------------------------------------------------------------------

/**
 * All fields optional (PATCH semantics).  Email is intentionally excluded —
 * changing email requires a separate verification flow to prevent account
 * hijacking (Module 14).  Passing `role_label: null` clears the field.
 *
 * @example update name only
 * { "full_name": "Alice Chen" }
 *
 * @example update all fields
 * {
 *   "full_name": "Alice Chen",
 *   "role_label": "Principal Engineer",
 *   "notification_prefs": { "channels": ["email"], "quiet_hours_enabled": false, "frequency": "batched" }
 * }
 *
 * @example clear role label
 * { "role_label": null }
 */
export const UpdateProfileBodySchema = z
  .object({
    full_name:          z.string().min(1).max(255).trim().optional(),
    /** Pass null to clear the role label. */
    role_label:         z.string().min(1).max(100).trim().nullable().optional(),
    notification_prefs: NotificationPrefsSchema.optional(),
  })
  .refine(
    (v) => Object.keys(v).length > 0,
    { message: 'At least one field must be provided.' },
  );

export type UpdateProfileBody = z.infer<typeof UpdateProfileBodySchema>;

// ---------------------------------------------------------------------------
// PATCH /users/me/password
// ---------------------------------------------------------------------------

/**
 * Password change body.
 *
 * `current_password` is REQUIRED for accounts that already have a password
 * (Rules §14.2).  It is OPTIONAL for SSO-only accounts that are setting a
 * password for the first time — the service detects this case via has_password.
 *
 * @example password-account user changing password
 * { "current_password": "Old!Pass1", "new_password": "New!Pass2" }
 *
 * @example SSO user adding a password for the first time
 * { "new_password": "My!First1Pass" }
 */
export const ChangePasswordBodySchema = z.object({
  current_password: z.string().min(1).max(PASSWORD_MAX_LENGTH).optional(),
  new_password:     PasswordFieldSchema,
});

export type ChangePasswordBody = z.infer<typeof ChangePasswordBodySchema>;

// ---------------------------------------------------------------------------
// Response schemas
// ---------------------------------------------------------------------------

/** Membership summary embedded in the /auth/me response. */
export const MembershipSummarySchema = z.object({
  membership_id:      z.string().uuid(),
  workspace_id:       z.string().uuid(),
  workspace_name:     z.string(),
  workspace_slug:     z.string(),
  workspace_logo_url: z.string().url().nullable(),
  workspace_timezone: z.string(),
  role:               z.enum(['admin', 'manager', 'developer']),
});

export type MembershipSummary = z.infer<typeof MembershipSummarySchema>;

/** Full user profile returned by GET /auth/me and POST /auth/register. */
export const UserProfileResponseSchema = z.object({
  id:                 z.string().uuid(),
  email:              z.string().email(),
  full_name:          z.string(),
  role_label:         z.string().nullable(),
  notification_prefs: NotificationPrefsSchema,
  /** True when the user has a password set (even if they also have SSO). */
  has_password:       z.boolean(),
  sso_provider:       z.string().nullable(),
  totp_enabled:       z.boolean(),
  created_at:         z.string().datetime(),
  updated_at:         z.string().datetime(),
  memberships:        z.array(MembershipSummarySchema),
});

export type UserProfileResponse = z.infer<typeof UserProfileResponseSchema>;

/** Returned by POST /auth/register and POST /auth/login. */
export const AuthSuccessResponseSchema = z.object({
  /** For mobile clients — web clients use the httpOnly cookie. */
  session_token: z.string(),
  user:          UserProfileResponseSchema,
});

export type AuthSuccessResponse = z.infer<typeof AuthSuccessResponseSchema>;

// ---------------------------------------------------------------------------
// GET /api/v1/auth/password-policy
// ---------------------------------------------------------------------------

/**
 * The current DevPulse password policy as a JSON object.
 * Returned by GET /api/v1/auth/password-policy (public, no auth).
 *
 * This is the canonical definition. Keep in sync with:
 *   - PasswordFieldSchema (Zod validation)
 *   - validatePasswordPolicy() in shared/utils/password.ts
 *   - docs/security-review.md checklist item on Argon2id
 *
 * @example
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
export const PasswordPolicyResponseSchema = z.object({
  /** Minimum password character length. */
  minLength:               z.number().int().positive(),
  /** Maximum password character length. */
  maxLength:               z.number().int().positive(),
  /** At least one uppercase letter (A–Z) required. */
  requiresUppercase:       z.boolean(),
  /** At least one digit (0–9) required. */
  requiresDigit:           z.boolean(),
  /** At least one special character (non-alphanumeric) required. */
  requiresSpecialChar:     z.boolean(),
  /** Number of most-recent passwords that cannot be reused (Rules §11.3.2). */
  disallowLastN:           z.number().int().nonnegative(),
  /** Minutes until a password reset link expires (PRD §14.2). */
  resetLinkExpiryMinutes:  z.number().int().positive(),
  /** Minutes until a magic link expires (PRD §14.1). */
  magicLinkExpiryMinutes:  z.number().int().positive(),
});

export type PasswordPolicyResponse = z.infer<typeof PasswordPolicyResponseSchema>;

/** The singleton policy object — always valid per the schema above. */
export const PASSWORD_POLICY: PasswordPolicyResponse = {
  minLength:              8,
  maxLength:              128,
  requiresUppercase:      true,
  requiresDigit:          true,
  requiresSpecialChar:    true,
  disallowLastN:          5,
  resetLinkExpiryMinutes: 60,
  magicLinkExpiryMinutes: 15,
} as const;

// ---------------------------------------------------------------------------
// POST /auth/magic-link/request
// ---------------------------------------------------------------------------

/**
 * Request a magic login link via email.
 * Always responds 200 regardless of whether the email exists (never oracle).
 *
 * @example
 * { "email": "alice@acme.com" }
 */
export const MagicLinkRequestBodySchema = z.object({
  /**
   * Email address to send the magic link to.
   * If no account exists for this email, request is silently dropped (no 404).
   */
  email: z.string().email().max(254).trim().toLowerCase(),
});

export type MagicLinkRequestBody = z.infer<typeof MagicLinkRequestBodySchema>;

// ---------------------------------------------------------------------------
// POST /auth/magic-link/consume
// ---------------------------------------------------------------------------

/**
 * Consume a magic login link token and create a session.
 *
 * @example
 * { "token": "randomopaquetoken64chars", "remember_me": false }
 */
export const MagicLinkConsumeBodySchema = z.object({
  /**
   * Raw magic link token received in the email URL query string.
   * The server never stores raw tokens — only SHA-256 hashes.
   */
  token:       z.string().min(32).max(256),
  remember_me: z.boolean().optional().default(false),
});

export type MagicLinkConsumeBody = z.infer<typeof MagicLinkConsumeBodySchema>;

// ---------------------------------------------------------------------------
// POST /auth/password-reset/request
// ---------------------------------------------------------------------------

/**
 * Request a password reset email.
 * Always responds 200 regardless of whether the email exists.
 *
 * @example
 * { "email": "alice@acme.com" }
 */
export const PasswordResetRequestBodySchema = z.object({
  email: z.string().email().max(254).trim().toLowerCase(),
});

export type PasswordResetRequestBody = z.infer<typeof PasswordResetRequestBodySchema>;

// ---------------------------------------------------------------------------
// POST /auth/password-reset/consume
// ---------------------------------------------------------------------------

/**
 * Consume a password reset token and set a new password.
 * All sessions for the user are revoked on success.
 *
 * @example
 * { "token": "randomopaquetoken64chars", "new_password": "New!Pass1" }
 */
export const PasswordResetConsumeBodySchema = z.object({
  /** Raw password reset token from the email link query string. */
  token:        z.string().min(32).max(256),
  new_password: PasswordFieldSchema,
});

export type PasswordResetConsumeBody = z.infer<typeof PasswordResetConsumeBodySchema>;

// ---------------------------------------------------------------------------
// GET /auth/sso/google  — initiate Google SSO flow
// ---------------------------------------------------------------------------

/**
 * Query parameters for initiating the Google SSO flow.
 * The backend stores code_verifier, generates code_challenge, and
 * redirects the browser to Google's authorization endpoint.
 *
 * @example
 * GET /auth/sso/google?redirect_uri=https%3A%2F%2Fapp.devpulse.io%2Fcallback
 */
export const SsoGoogleStartQuerySchema = z.object({
  /**
   * The URI Google will redirect back to after authorization.
   * Must be one of the registered redirect URIs in the Google OAuth app.
   */
  redirect_uri: z.string().url().max(2048),
});

export type SsoGoogleStartQuery = z.infer<typeof SsoGoogleStartQuerySchema>;

// ---------------------------------------------------------------------------
// GET /auth/sso/google/callback — Google SSO callback
// ---------------------------------------------------------------------------

/**
 * Query parameters sent by Google to the callback endpoint.
 * Either (code + state) for success, or (error) for denial/cancellation.
 *
 * @example success
 * { "code": "4/0AX...", "state": "random-csrf-token" }
 *
 * @example user denied access
 * { "error": "access_denied", "state": "random-csrf-token" }
 */
export const SsoGoogleCallbackQuerySchema = z.union([
  z.object({
    code:  z.string().min(1),
    state: z.string().min(1),
  }),
  z.object({
    error: z.string().min(1),
    state: z.string().min(1).optional(),
  }),
]);

export type SsoGoogleCallbackQuery = z.infer<typeof SsoGoogleCallbackQuerySchema>;
