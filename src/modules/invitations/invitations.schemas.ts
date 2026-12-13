/**
 * Zod schemas for the invitations module (PRD §1.3, §1.6).
 * Shared with the web client via the monorepo's shared-types package.
 */

import { z } from 'zod';

// ---------------------------------------------------------------------------
// POST /workspaces/:workspaceId/invitations  — request body
// ---------------------------------------------------------------------------

export const SingleInvitationSchema = z.object({
  /**
   * Email address to invite. Stored case-insensitively (CITEXT).
   * @example "alice@example.com"
   */
  email: z.string().email().max(254),

  /**
   * Role to assign on acceptance.
   * @example "developer"
   */
  role: z.enum(['admin', 'manager', 'developer']),
});

/**
 * Body accepts either a single invitation or a CSV-style array.
 * Array input enables bulk invite (PRD §1.6).
 *
 * @example Single:  { "email": "bob@acme.com", "role": "developer" }
 * @example Bulk:    [ { "email": "alice@acme.com", "role": "developer" }, ... ]
 */
export const CreateInvitationBodySchema = z.union([
  SingleInvitationSchema,
  z.array(SingleInvitationSchema).min(1).max(100),
]);

export type CreateInvitationBody = z.infer<typeof CreateInvitationBodySchema>;

// ---------------------------------------------------------------------------
// POST /invitations/:token/accept  — request body
// ---------------------------------------------------------------------------

export const AcceptInvitationBodySchema = z.object({
  /**
   * Raw token from the invitation email link.
   * Must be at least 43 chars (base64url of 32 random bytes).
   */
  token: z.string().min(43).max(128),

  // ── Consent choices made at acceptance time ───────────────────────────────
  /**
   * Grant metric drill-down visibility to managers.
   * Can be changed later via PATCH /memberships/:id/consent.
   * @example true
   */
  metrics_consent: z.boolean(),

  /**
   * Grant AI weekly narrative sharing with managers.
   * @example false
   */
  ai_narrative_consent: z.boolean(),

  // ── New-user account setup (only when the email has no DevPulse account yet) ─
  /**
   * Full display name. Required when creating a new account.
   * @example "Alice Nguyen"
   */
  full_name: z.string().min(1).max(255).optional(),

  /**
   * Password for new email+password accounts.
   * Min 8 chars; strength validated server-side (Rules §11.3.2).
   * Omit when authenticating via Google SSO or when an account already exists.
   */
  password: z.string().min(8).max(128).optional(),
});

export type AcceptInvitationBody = z.infer<typeof AcceptInvitationBodySchema>;

// ---------------------------------------------------------------------------
// Response schemas
// ---------------------------------------------------------------------------

export const InvitationResponseSchema = z.object({
  id:           z.string().uuid(),
  workspace_id: z.string().uuid(),
  email:        z.string().email().nullable(),
  role:         z.enum(['admin', 'manager', 'developer']),
  status:       z.enum(['pending', 'accepted', 'revoked', 'expired']),
  expires_at:   z.string().datetime(),
  resent_count: z.number().int().nonnegative(),
  resent_at:    z.string().datetime().nullable(),
  accepted_at:  z.string().datetime().nullable(),
  revoked_at:   z.string().datetime().nullable(),
  created_at:   z.string().datetime(),
});

export type InvitationResponse = z.infer<typeof InvitationResponseSchema>;

/**
 * Row-level result for bulk invitation.
 * Returns per-row success or error so the caller gets a 207-style response.
 */
export const BulkInviteRowResultSchema = z.discriminatedUnion('ok', [
  z.object({
    ok:    z.literal(true),
    email: z.string().email().nullable(),
    data:  InvitationResponseSchema,
  }),
  z.object({
    ok:      z.literal(false),
    email:   z.string().email().nullable(),
    code:    z.string(),
    message: z.string(),
  }),
]);

export const BulkInviteResponseSchema = z.object({
  results: z.array(BulkInviteRowResultSchema),
});

export type BulkInviteResponse = z.infer<typeof BulkInviteResponseSchema>;

/** Paginated list response for GET /workspaces/:id/invitations */
export const InvitationListResponseSchema = z.object({
  items:      z.array(InvitationResponseSchema),
  nextCursor: z.string().nullable(),
});

export type InvitationListResponse = z.infer<typeof InvitationListResponseSchema>;

/** Acceptance response — includes a session token so the developer is immediately logged in. */
export const AcceptInvitationResponseSchema = z.object({
  membership_id:        z.string().uuid(),
  workspace_id:         z.string().uuid(),
  role:                 z.enum(['admin', 'manager', 'developer']),
  consent_state:        z.enum(['accepted_no_consent', 'individual_consent']),
  metrics_consent:      z.boolean(),
  ai_narrative_consent: z.boolean(),
  /** Short-lived session token (httpOnly cookie set separately for web clients). */
  session_token:        z.string(),
});

export type AcceptInvitationResponse = z.infer<typeof AcceptInvitationResponseSchema>;
