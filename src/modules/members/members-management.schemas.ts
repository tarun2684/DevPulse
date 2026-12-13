/**
 * Zod schemas for Module 11.2 Member Management.
 *
 * Covers the admin UX endpoints for viewing, editing, and managing members
 * post-onboarding.  Builds on Module 1.6 (invitations + memberships).
 *
 * Endpoints:
 *   GET  /workspaces/:id/members           MemberListQuerySchema
 *   GET  /memberships/:id                  (no body — path param only)
 *   PATCH /memberships/:id                 PatchMemberBodySchema
 *   DELETE /memberships/:id               (no body)
 *   POST /memberships/:id/reinvite         (no body)
 *   POST /workspaces/:id/transfer-admin    TransferAdminBodySchema
 *   POST /memberships/:id/leave            CreateLeaveBodySchema
 *   GET  /memberships/:id/leave            (no body)
 *   DELETE /leave/:id                      (no body)
 */

import { z } from 'zod';

// ---------------------------------------------------------------------------
// GET /workspaces/:id/members — query params
// ---------------------------------------------------------------------------

/**
 * Query parameters for the paginated member list.
 *
 * @example filter active admins
 * GET /workspaces/abc.../members?role=admin&status=active
 *
 * @example members without git identities
 * GET /workspaces/abc.../members?hasLinkedIdentities=false
 */
export const MemberListQuerySchema = z.object({
  role:               z.enum(['admin', 'manager', 'developer']).optional(),
  status:             z.enum(['invited', 'active', 'removed']).optional(),
  consent_state:      z
    .enum(['not_invited', 'pending', 'accepted_no_consent', 'individual_consent', 'paused'])
    .optional(),
  hasLinkedIdentities: z
    .string()
    .transform((v) => (v === 'true' ? true : v === 'false' ? false : undefined))
    .pipe(z.boolean().optional())
    .optional(),
  cursor:             z.string().max(512).optional(),
  limit:              z
    .string()
    .transform(Number)
    .pipe(z.number().int().min(1).max(100))
    .default(50),
});

export type MemberListQuery = z.infer<typeof MemberListQuerySchema>;

// ---------------------------------------------------------------------------
// PATCH /memberships/:id — body
// ---------------------------------------------------------------------------

/**
 * Partial update for a membership.  At least one field must be present.
 *
 * @example promote to admin
 * { "role": "admin" }
 *
 * @example add private admin note
 * { "adminNotes": "On sabbatical Aug 2026. Do not remove." }
 *
 * @example demote and add note in one call
 * { "role": "developer", "adminNotes": "Moved from IC to management." }
 */
export const PatchMemberBodySchema = z
  .object({
    role:       z.enum(['admin', 'manager', 'developer']).optional(),
    adminNotes: z.string().max(2000).nullable().optional(),
  })
  .refine(
    (v) => v.role !== undefined || v.adminNotes !== undefined,
    { message: 'At least one of role or adminNotes must be provided.' },
  );

export type PatchMemberBody = z.infer<typeof PatchMemberBodySchema>;

// ---------------------------------------------------------------------------
// POST /workspaces/:id/transfer-admin — body
// ---------------------------------------------------------------------------

/**
 * Transfers admin role to another member.
 *
 * The current admin must supply their password for re-verification.
 * `newRole` is the role the current admin will hold after the transfer.
 *
 * @example transfer to alice, current admin becomes manager
 * {
 *   "toMembershipId": "3fa85f64-...",
 *   "newRole": "manager",
 *   "currentPassword": "••••••••"
 * }
 */
export const TransferAdminBodySchema = z.object({
  /** Membership ID of the target member who will become the new admin. */
  toMembershipId:  z.string().uuid(),
  /** Role the current admin will hold after transfer. */
  newRole:         z.enum(['manager', 'developer']),
  /** Current admin's password — used for in-flow re-verification. */
  currentPassword: z.string().min(1).max(1024),
});

export type TransferAdminBody = z.infer<typeof TransferAdminBodySchema>;

// ---------------------------------------------------------------------------
// POST /memberships/:id/leave — body
// ---------------------------------------------------------------------------

/**
 * Records a leave period.
 *
 * PRODUCT-DECISION-PENDING (PRD Appendix A): both admin and developer can
 * log leave.  This reflects the current implementation; awaiting product
 * confirmation on ownership model.
 *
 * @example full-week leave
 * { "startDate": "2026-08-04", "endDate": "2026-08-08", "reason": "Annual leave" }
 *
 * @example single day (no reason)
 * { "startDate": "2026-09-15", "endDate": "2026-09-15" }
 */
export const CreateLeaveBodySchema = z
  .object({
    /** ISO 8601 date (YYYY-MM-DD). No timezone — interpreted in workspace timezone. */
    startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Must be YYYY-MM-DD'),
    /** ISO 8601 date (YYYY-MM-DD). Must be >= startDate. */
    endDate:   z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Must be YYYY-MM-DD'),
    reason:    z.string().max(500).optional(),
  })
  .refine(
    (v) => v.endDate >= v.startDate,
    { message: 'endDate must be on or after startDate.', path: ['endDate'] },
  );

export type CreateLeaveBody = z.infer<typeof CreateLeaveBodySchema>;

// ---------------------------------------------------------------------------
// Response schemas
// ---------------------------------------------------------------------------

/** Inline git identity within a member response. */
export const PlatformUsernameSchema = z.object({
  id:               z.string().uuid(),
  platform:         z.enum(['github', 'gitlab']),
  handle:           z.string(),
  external_user_id: z.string().nullable(),
});

export type PlatformUsername = z.infer<typeof PlatformUsernameSchema>;

/** Full member detail — used for both list items and the detail endpoint. */
export const MemberDetailResponseSchema = z.object({
  membership_id:        z.string().uuid(),
  workspace_id:         z.string().uuid(),
  user_id:              z.string().uuid(),
  full_name:            z.string(),
  email:                z.string().email().nullable(),
  role:                 z.enum(['admin', 'manager', 'developer']),
  status:               z.enum(['invited', 'active', 'removed']),
  admin_notes:          z.string().nullable(),
  joined_at:            z.string().datetime(),
  removed_at:           z.string().datetime().nullable(),
  /** Visible to admins for operational management (PRD §11.3). */
  consent_state:        z
    .enum(['not_invited', 'pending', 'accepted_no_consent', 'individual_consent', 'paused'])
    .nullable(),
  metrics_consent:      z.boolean(),
  ai_narrative_consent: z.boolean(),
  invited_at:           z.string().datetime().nullable(),
  accepted_at:          z.string().datetime().nullable(),
  consent_granted_at:   z.string().datetime().nullable(),
  paused_at:            z.string().datetime().nullable(),
  consent_updated_at:   z.string().datetime().nullable(),
  /** Date of most recent daily activity (from dev_daily_aggregates). */
  last_active_at:       z.string().nullable(),
  /** All linked git handles. Empty array when none. */
  platform_usernames:   z.array(PlatformUsernameSchema),
});

export type MemberDetailResponse = z.infer<typeof MemberDetailResponseSchema>;

/** Paginated member list response. */
export const MemberListResponseSchema = z.object({
  items:      z.array(MemberDetailResponseSchema),
  nextCursor: z.string().nullable(),
});

export type MemberListResponse = z.infer<typeof MemberListResponseSchema>;

/** Response for PATCH /memberships/:id. */
export const PatchMemberResponseSchema = z.object({
  membership_id: z.string().uuid(),
  workspace_id:  z.string().uuid(),
  user_id:       z.string().uuid(),
  role:          z.enum(['admin', 'manager', 'developer']),
  status:        z.enum(['invited', 'active', 'removed']),
  admin_notes:   z.string().nullable(),
  updated_at:    z.string().datetime(),
});

export type PatchMemberResponse = z.infer<typeof PatchMemberResponseSchema>;

/** Response for DELETE /memberships/:id. */
export const RemoveMemberResponseSchema = z.object({
  membership_id: z.string().uuid(),
  workspace_id:  z.string().uuid(),
  user_id:       z.string().uuid(),
  role:          z.enum(['admin', 'manager', 'developer']),
  status:        z.literal('removed'),
  removed_at:    z.string().datetime(),
});

export type RemoveMemberResponse = z.infer<typeof RemoveMemberResponseSchema>;

/** Response for POST /memberships/:id/reinvite. */
export const ReinviteResponseSchema = z.object({
  membership_id: z.string().uuid(),
  email:         z.string().email().nullable(),
  role:          z.enum(['admin', 'manager', 'developer']),
  expires_at:    z.string().datetime(),
  resent_count:  z.number().int(),
});

export type ReinviteResponse = z.infer<typeof ReinviteResponseSchema>;

/** Response for POST /workspaces/:id/transfer-admin. */
export const TransferAdminResponseSchema = z.object({
  /** Membership ID of the new admin. */
  new_admin_membership_id:     z.string().uuid(),
  /** Membership ID of the former admin (now has newRole). */
  former_admin_membership_id:  z.string().uuid(),
  new_admin_role:              z.literal('admin'),
  former_admin_role:           z.enum(['manager', 'developer']),
});

export type TransferAdminResponse = z.infer<typeof TransferAdminResponseSchema>;

/** A single leave entry. */
export const LeaveEntryResponseSchema = z.object({
  id:            z.string().uuid(),
  membership_id: z.string().uuid(),
  workspace_id:  z.string().uuid(),
  start_date:    z.string(),
  end_date:      z.string(),
  reason:        z.string().nullable(),
  logged_by:     z.string().uuid(),
  created_at:    z.string().datetime(),
});

export type LeaveEntryResponse = z.infer<typeof LeaveEntryResponseSchema>;

/** Paginated leave list response. */
export const LeaveListResponseSchema = z.object({
  items: z.array(LeaveEntryResponseSchema),
});

export type LeaveListResponse = z.infer<typeof LeaveListResponseSchema>;
