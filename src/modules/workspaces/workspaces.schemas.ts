/**
 * Zod schemas for the workspaces module (PRD §1.1, §11.1).
 *
 * All schemas are the single source of validation truth and are shared with
 * the web client via the monorepo's shared-types package (Rules §8.3.1).
 *
 * Covers:
 *   1.1 — name, timezone, industry_tag, slug (server-generated), logo
 *   1.9 / 11.1 — report schedule: working_days, daily_report_time,
 *                weekly_digest_day, report_channels, weekend_skip,
 *                retention_months
 *   11.1 — workspace_flags: pseudonymise_names, leaderboard_enabled,
 *           developer_card_enabled
 *   11.1 — delete flow: confirmation = workspace slug (not name)
 */

import { z } from 'zod';

// ---------------------------------------------------------------------------
// Logo upload constants
// ---------------------------------------------------------------------------

/**
 * Accepted MIME types for logo upload (PRD §11.1, spec: jpg/png/svg).
 * webp and gif are retained for backwards-compatibility.
 */
export const LOGO_ALLOWED_MIME_TYPES = [
  'image/jpeg',
  'image/png',
  'image/svg+xml',
  'image/webp',
  'image/gif',
] as const;

export const LOGO_MAX_BYTES = 2 * 1024 * 1024; // 2 MB

// ---------------------------------------------------------------------------
// POST /workspaces — request body
// ---------------------------------------------------------------------------

/**
 * Body for workspace creation (PRD §1.1).
 *
 * @example
 * {
 *   "name": "Acme Engineering",
 *   "timezone": "Asia/Calcutta",
 *   "industry_tag": "fintech"
 * }
 */
export const CreateWorkspaceBodySchema = z.object({
  name:         z.string().min(1).max(100).trim(),
  timezone:     z.string().min(1).max(100).trim(),
  industry_tag: z.string().min(1).max(50).trim().optional(),
});

export type CreateWorkspaceBody = z.infer<typeof CreateWorkspaceBodySchema>;

// ---------------------------------------------------------------------------
// PATCH /workspaces/:id — request body
// ---------------------------------------------------------------------------

/**
 * All fields are optional (PATCH semantics).
 * Service merges prior row state + patch fields before calling repository.
 * Sending `industry_tag: null` clears the field.
 *
 * @example update name only
 * { "name": "Acme Platform Team" }
 *
 * @example update report schedule
 * {
 *   "working_days": [1,2,3,4,5],
 *   "daily_report_time": "08:30",
 *   "weekly_digest_day": 5,
 *   "report_channels": ["email"],
 *   "weekend_skip": true
 * }
 *
 * @example change retention window
 * { "retention_months": 6 }
 */
export const UpdateWorkspaceBodySchema = z
  .object({
    name:         z.string().min(1).max(100).trim().optional(),
    timezone:     z.string().min(1).max(100).trim().optional(),
    industry_tag: z.string().min(1).max(50).trim().nullable().optional(),

    /**
     * Data retention window in months (3–24). PRD §11.1.
     * Reducing retention triggers an audit log entry; raw events past the
     * new window are pruned on the next Module 2.7 maintenance cycle.
     */
    retention_months: z.number().int().min(3).max(24).optional(),

    /**
     * ISO weekday numbers (1=Mon … 7=Sun). Min 1, max 7 elements.
     * Must be a subset of [1,2,3,4,5,6,7] with no duplicates.
     */
    working_days: z
      .array(z.number().int().min(1).max(7))
      .min(1)
      .max(7)
      .refine(
        (days) => new Set(days).size === days.length,
        { message: 'working_days must not contain duplicate values.' },
      )
      .optional(),

    /**
     * HH:MM daily report delivery time in workspace local timezone.
     * @example "09:00"
     */
    daily_report_time: z
      .string()
      .regex(/^\d{2}:\d{2}$/, 'Must be HH:MM format')
      .optional(),

    /**
     * Day of week for weekly digest. 1=Mon … 7=Sun. Default 5 (Friday).
     */
    weekly_digest_day: z.number().int().min(1).max(7).optional(),

    /**
     * Report delivery channels. At least one required.
     */
    report_channels: z.array(z.enum(['email', 'in_app'])).min(1).optional(),

    /**
     * When true, skip daily report on days with zero team activity (PRD §5.5).
     */
    weekend_skip: z.boolean().optional(),

    /**
     * When true, all output surfaces replace developer names with pseudonyms
     * (PRD §14.6, Rules §4.10.3).  Stored in workspaces.pseudonymise.
     * The workspace_flags.pseudonymise_names flag is the authoritative source
     * and is managed via PATCH /flags; this field keeps the workspaces row
     * in sync.
     */
    pseudonymise: z.boolean().optional(),
  })
  .refine(
    (v) => Object.keys(v).length > 0,
    { message: 'At least one field must be provided for update.' },
  );

export type UpdateWorkspaceBody = z.infer<typeof UpdateWorkspaceBodySchema>;

// ---------------------------------------------------------------------------
// DELETE /workspaces/:id — request body
// ---------------------------------------------------------------------------

/**
 * Typed confirmation required to delete a workspace (PRD §11.1).
 * The value must exactly equal the workspace's **slug** (not name).
 *
 * @example
 * { "confirmationText": "acme-engineering" }
 */
export const DeleteWorkspaceBodySchema = z.object({
  /**
   * Must equal workspace.slug exactly (case-sensitive).
   * Using the slug (immutable URL-safe string) rather than the name makes
   * accidental deletion even less likely and is unambiguous.
   */
  confirmationText: z.string().min(1).max(120),
});

export type DeleteWorkspaceBody = z.infer<typeof DeleteWorkspaceBodySchema>;

// ---------------------------------------------------------------------------
// PATCH /workspaces/:id/flags — request body
// ---------------------------------------------------------------------------

/**
 * All fields optional (PATCH semantics).
 * Each changed field produces a separate audit_log entry with prior + new value.
 *
 * @example enable leaderboard only
 * { "leaderboardEnabled": true }
 *
 * @example enable pseudonymisation
 * { "pseudonymiseNames": true }
 */
export const PatchWorkspaceFlagsBodySchema = z
  .object({
    /**
     * PRD §14.6, Rules §4.10.3.
     * Replaces developer names with stable pseudonyms on all output surfaces.
     */
    pseudonymiseNames: z.boolean().optional(),

    /**
     * PRD §7.6, Rules §4.10.2.
     * When false, GET /dashboard/leaderboard returns 404 FEATURE_DISABLED.
     */
    leaderboardEnabled: z.boolean().optional(),

    /**
     * PRD §5.3.
     * When false, developer daily card is omitted from report generation.
     */
    developerCardEnabled: z.boolean().optional(),
  })
  .refine(
    (v) => Object.keys(v).length > 0,
    { message: 'At least one flag must be provided.' },
  );

export type PatchWorkspaceFlagsBody = z.infer<typeof PatchWorkspaceFlagsBodySchema>;

// ---------------------------------------------------------------------------
// Response schemas
// ---------------------------------------------------------------------------

/** workspace_flags sub-object embedded in the settings response. */
export const WorkspaceFlagsSchema = z.object({
  leaderboardEnabled:   z.boolean(),
  developerCardEnabled: z.boolean(),
  pseudonymiseNames:    z.boolean(),
  updatedAt:            z.string().datetime().nullable(),
});

export type WorkspaceFlags = z.infer<typeof WorkspaceFlagsSchema>;

/**
 * Full workspace settings response for GET /:id (Module 11.1).
 * Returned by admin and manager callers.  Includes flags + holiday summary.
 */
export const WorkspaceSettingsResponseSchema = z.object({
  id:                   z.string().uuid(),
  slug:                 z.string(),
  name:                 z.string(),
  timezone:             z.string(),
  industry_tag:         z.string().nullable(),
  logo_url:             z.string().url().nullable(),
  retention_months:     z.number().int(),
  working_days:         z.array(z.number().int()),
  daily_report_time:    z.string(),
  weekly_digest_day:    z.number().int(),
  report_channels:      z.array(z.string()),
  weekend_skip:         z.boolean(),
  pseudonymise:         z.boolean(),
  status:               z.enum(['active', 'pending_delete']),
  delete_at:            z.string().datetime().nullable(),
  created_at:           z.string().datetime(),
  updated_at:           z.string().datetime(),
  my_role:              z.enum(['admin', 'manager', 'developer']),
  flags:                WorkspaceFlagsSchema,
  /** Count of declared holidays in the current calendar year. */
  holiday_count_this_year: z.number().int(),
});

export type WorkspaceSettingsResponse = z.infer<typeof WorkspaceSettingsResponseSchema>;

/**
 * Full workspace response — used by create, list, and existing update paths.
 * Kept for backwards compatibility with non-settings callers.
 */
export const WorkspaceResponseSchema = z.object({
  id:                z.string().uuid(),
  slug:              z.string(),
  name:              z.string(),
  timezone:          z.string(),
  industry_tag:      z.string().nullable(),
  logo_url:          z.string().url().nullable(),
  retention_months:  z.number().int(),
  working_days:      z.array(z.number().int()),
  daily_report_time: z.string(),
  weekly_digest_day: z.number().int(),
  report_channels:   z.array(z.string()),
  weekend_skip:      z.boolean(),
  pseudonymise:      z.boolean(),
  created_at:        z.string().datetime(),
  updated_at:        z.string().datetime(),
});

export type WorkspaceResponse = z.infer<typeof WorkspaceResponseSchema>;

/** Workspace list item — includes the calling user's role. */
export const WorkspaceListItemSchema = WorkspaceResponseSchema.extend({
  membership_id: z.string().uuid(),
  my_role:       z.enum(['admin', 'manager', 'developer']),
});

export type WorkspaceListItem = z.infer<typeof WorkspaceListItemSchema>;

/** Returned by POST /workspaces — workspace + creator's role. */
export const CreateWorkspaceResponseSchema = WorkspaceResponseSchema.extend({
  membership_id: z.string().uuid(),
  my_role:       z.literal('admin'),
});

export type CreateWorkspaceResponse = z.infer<typeof CreateWorkspaceResponseSchema>;

/** Returned by POST /:id/logo and DELETE /:id/logo. */
export const WorkspaceLogoResponseSchema = z.object({
  id:         z.string().uuid(),
  slug:       z.string(),
  name:       z.string(),
  logo_url:   z.string().url().nullable(),
  updated_at: z.string().datetime(),
});

export type WorkspaceLogoResponse = z.infer<typeof WorkspaceLogoResponseSchema>;

/** Returned by PATCH /flags. */
export const WorkspaceFlagsResponseSchema = z.object({
  workspaceId: z.string().uuid(),
  flags:       WorkspaceFlagsSchema,
});

export type WorkspaceFlagsResponse = z.infer<typeof WorkspaceFlagsResponseSchema>;

/** Returned by DELETE /workspaces/:id. */
export const DeleteWorkspaceResponseSchema = z.object({
  id:         z.string().uuid(),
  slug:       z.string(),
  status:     z.literal('pending_delete'),
  delete_at:  z.string().datetime(),
  deleted_at: z.string().datetime(),
  exportJobId: z.string(),
});

export type DeleteWorkspaceResponse = z.infer<typeof DeleteWorkspaceResponseSchema>;
