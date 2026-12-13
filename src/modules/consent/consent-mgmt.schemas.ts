/**
 * Zod schemas for Module 11.3 — Consent Management (admin view).
 *
 * These schemas cover three read/resend endpoints.  There is intentionally
 * NO write schema for modifying a developer's consent — that path exists
 * exclusively in consent.schemas.ts and is enforced to only accept the
 * developer's own user ID (Rules §4.4.1, CONSENT_SELF_ONLY).
 *
 * Endpoints:
 *   GET  /api/v1/workspaces/:id/consent-states            ConsentListQuerySchema
 *   POST /api/v1/memberships/:id/resend-consent-invitation (no body)
 *   GET  /api/v1/memberships/:id/consent-audit             (no body)
 */

import { z } from 'zod';

// ---------------------------------------------------------------------------
// GET /api/v1/workspaces/:id/consent-states — query params
// ---------------------------------------------------------------------------

/**
 * Query parameters for the paginated consent state list.
 *
 * @example filter to pending members
 * GET /workspaces/abc.../consent-states?state=pending
 *
 * @example next page using cursor
 * GET /workspaces/abc.../consent-states?cursor=eyJjcmVhdGVkQXQi...
 */
export const ConsentListQuerySchema = z.object({
  /** Filter to a single consent state. Omit for all states. */
  state: z
    .enum(['not_invited', 'pending', 'accepted_no_consent', 'individual_consent', 'paused'])
    .optional(),
  /** Base64url-encoded keyset cursor from `nextCursor` in a previous response. */
  cursor: z.string().max(512).optional(),
  /** Page size, 1–100. Default 50. */
  limit: z
    .string()
    .transform(Number)
    .pipe(z.number().int().min(1).max(100))
    .default(50),
});

export type ConsentListQuery = z.infer<typeof ConsentListQuerySchema>;

// ---------------------------------------------------------------------------
// Response schemas
// ---------------------------------------------------------------------------

/**
 * Summary aggregate returned at the top of the consent list.
 * count_by_state is a map of consent_state value → member count.
 * Always computed over the ENTIRE workspace (not just the current page).
 *
 * @example
 * {
 *   "not_invited": 0,
 *   "pending": 3,
 *   "accepted_no_consent": 5,
 *   "individual_consent": 12,
 *   "paused": 1
 * }
 */
export const ConsentSummarySchema = z.object({
  not_invited:          z.number().int().default(0),
  pending:              z.number().int().default(0),
  accepted_no_consent:  z.number().int().default(0),
  individual_consent:   z.number().int().default(0),
  paused:               z.number().int().default(0),
});

export type ConsentSummary = z.infer<typeof ConsentSummarySchema>;

/**
 * One row in the consent state list.
 * All fields are present; admin operational visibility (PRD §11.3).
 * Name and email honour workspace pseudonymise_names flag — the service
 * layer applies the flag; the schema always has them present (may be
 * pseudonym strings, never omitted).
 *
 * @example active member with full consent
 * {
 *   "membership_id": "3fa85f64-...",
 *   "user_id": "a1b2c3d4-...",
 *   "full_name": "Alice Tan",
 *   "email": "alice@example.com",
 *   "role": "developer",
 *   "membership_status": "active",
 *   "consent_state": "individual_consent",
 *   "metrics_consent": true,
 *   "ai_narrative_consent": false,
 *   "invitation_sent_at": "2025-01-09T08:00:00Z",
 *   "invitation_accepted_at": "2025-01-10T09:00:00Z",
 *   "consent_last_updated_at": "2025-01-10T09:05:00Z",
 *   "consent_granted_at": "2025-01-10T09:05:00Z",
 *   "paused_at": null,
 *   "invitation_resent_count": 0
 * }
 */
export const ConsentListItemSchema = z.object({
  membership_id:            z.string().uuid(),
  user_id:                  z.string().uuid(),
  full_name:                z.string(),
  email:                    z.string().nullable(),
  role:                     z.enum(['admin', 'manager', 'developer']),
  membership_status:        z.enum(['invited', 'active', 'removed']),
  member_since:             z.string().datetime(),
  consent_state:            z.enum([
    'not_invited', 'pending', 'accepted_no_consent', 'individual_consent', 'paused',
  ]),
  metrics_consent:          z.boolean(),
  ai_narrative_consent:     z.boolean(),
  consent_granted_at:       z.string().datetime().nullable(),
  paused_at:                z.string().datetime().nullable(),
  consent_last_updated_at:  z.string().datetime().nullable(),
  /** From the invitations table — when the invitation email was first sent. */
  invitation_sent_at:       z.string().datetime().nullable(),
  /** From the invitations table — when the developer clicked Accept. */
  invitation_accepted_at:   z.string().datetime().nullable(),
  /** How many times the invitation has been resent by an admin. */
  invitation_resent_count:  z.number().int(),
  /** Most recent resend timestamp (null if never resent). */
  invitation_resent_at:     z.string().datetime().nullable(),
});

export type ConsentListItem = z.infer<typeof ConsentListItemSchema>;

/** Paginated response for GET /workspaces/:id/consent-states. */
export const ConsentListResponseSchema = z.object({
  /** Summary counts across the entire workspace (not just this page). */
  summary:    ConsentSummarySchema,
  items:      z.array(ConsentListItemSchema),
  nextCursor: z.string().nullable(),
});

export type ConsentListResponse = z.infer<typeof ConsentListResponseSchema>;

/**
 * Response for POST /memberships/:id/resend-consent-invitation.
 * Returns the updated invitation metadata confirming the resend.
 *
 * @example
 * {
 *   "membership_id": "3fa85f64-...",
 *   "email": "bob@example.com",
 *   "expires_at": "2026-07-11T10:00:00Z",
 *   "resent_count": 2,
 *   "resent_at": "2026-07-08T10:00:00Z"
 * }
 */
export const ResendConsentInvitationResponseSchema = z.object({
  membership_id: z.string().uuid(),
  email:         z.string().email().nullable(),
  expires_at:    z.string().datetime(),
  resent_count:  z.number().int().min(1),
  resent_at:     z.string().datetime(),
});

export type ResendConsentInvitationResponse = z.infer<typeof ResendConsentInvitationResponseSchema>;

/**
 * One entry in the consent audit timeline.
 * Drawn from audit_log WHERE action_type LIKE 'consent.%'.
 *
 * @example developer grants individual consent
 * {
 *   "audit_id": 4201,
 *   "action_type": "consent.update",
 *   "actor_user_id": "a1b2c3d4-...",
 *   "actor_full_name": "Alice Tan",
 *   "prior_state": { "state": "accepted_no_consent", "metrics_consent": false, ... },
 *   "new_state":   { "state": "individual_consent",  "metrics_consent": true,  ... },
 *   "metadata":    { "action": "update" },
 *   "created_at":  "2025-01-10T09:05:00Z"
 * }
 */
export const ConsentAuditEntrySchema = z.object({
  audit_id:        z.number().int(),
  action_type:     z.string(),
  actor_user_id:   z.string().uuid().nullable(),
  actor_full_name: z.string().nullable(),
  prior_state:     z.record(z.string(), z.unknown()).nullable(),
  new_state:       z.record(z.string(), z.unknown()).nullable(),
  metadata:        z.record(z.string(), z.unknown()),
  created_at:      z.string().datetime(),
});

export type ConsentAuditEntry = z.infer<typeof ConsentAuditEntrySchema>;

/** Response for GET /memberships/:id/consent-audit. */
export const ConsentAuditTimelineResponseSchema = z.object({
  membership_id: z.string().uuid(),
  items:         z.array(ConsentAuditEntrySchema),
});

export type ConsentAuditTimelineResponse = z.infer<typeof ConsentAuditTimelineResponseSchema>;
