/**
 * Zod schemas for the members module (PRD §1.6).
 * Covers: role change, member removal, git identity link/list, and the
 * enhanced member-detail response that includes git identities.
 */

import { z } from 'zod';

// ---------------------------------------------------------------------------
// PATCH /memberships/:membershipId  — change role
// ---------------------------------------------------------------------------

/**
 * Role-change request body.  Admin only.
 *
 * @example promote to admin
 * { "role": "admin" }
 *
 * @example demote to developer
 * { "role": "developer" }
 */
export const ChangeRoleBodySchema = z.object({
  role: z.enum(['admin', 'manager', 'developer']),
}).strict();

export type ChangeRoleBody = z.infer<typeof ChangeRoleBodySchema>;

// ---------------------------------------------------------------------------
// Git identity request/response
// ---------------------------------------------------------------------------

/**
 * Body for linking a new git handle to a membership.
 *
 * @example link GitHub personal account
 * { "platform": "github", "handle": "alice-nguyen" }
 *
 * @example link GitLab group account with known numeric ID
 * { "platform": "gitlab", "handle": "alice.nguyen", "external_user_id": "987654" }
 */
export const AddGitIdentityBodySchema = z.object({
  platform:        z.enum(['github', 'gitlab']),

  /**
   * The git username exactly as it appears in commits and platform profiles.
   * Stored as-is; uniqueness within the workspace is enforced case-insensitively.
   */
  handle:          z.string().min(1).max(255).trim(),

  /**
   * Optional platform numeric user ID.  When provided, the ingestion pipeline
   * can reliably match commits even after a handle rename.
   */
  external_user_id: z.string().max(50).optional(),
});

export type AddGitIdentityBody = z.infer<typeof AddGitIdentityBodySchema>;

export const GitIdentityResponseSchema = z.object({
  id:               z.string().uuid(),
  workspace_id:     z.string().uuid(),
  membership_id:    z.string().uuid(),
  platform:         z.enum(['github', 'gitlab']),
  handle:           z.string(),
  external_user_id: z.string().nullable(),
  created_at:       z.string().datetime(),
});

export type GitIdentityResponse = z.infer<typeof GitIdentityResponseSchema>;

// ---------------------------------------------------------------------------
// Member response (used for role change and removal responses)
// ---------------------------------------------------------------------------

export const MemberResponseSchema = z.object({
  membership_id: z.string().uuid(),
  workspace_id:  z.string().uuid(),
  user_id:       z.string().uuid(),
  role:          z.enum(['admin', 'manager', 'developer']),
  status:        z.enum(['invited', 'active', 'removed']),
  updated_at:    z.string().datetime(),
});

export type MemberResponse = z.infer<typeof MemberResponseSchema>;
