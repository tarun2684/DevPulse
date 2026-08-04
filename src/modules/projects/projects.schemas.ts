/**
 * Zod schemas for the projects module (PRD §1.7).
 *
 * Covers: project CRUD, lifecycle transitions, member/repo assignment,
 * and all response shapes.  No consent guard needed — project configuration
 * is admin workspace data, not individual developer metrics.
 */

import { z } from 'zod';

// ---------------------------------------------------------------------------
// Project status
// ---------------------------------------------------------------------------

export const ProjectStatusSchema = z.enum(['active', 'archived', 'pending_delete']);
export type ProjectStatus = z.infer<typeof ProjectStatusSchema>;

// ---------------------------------------------------------------------------
// POST /workspaces/:wsId/projects
// ---------------------------------------------------------------------------

/**
 * @example minimal
 * { "name": "Payments API" }
 *
 * @example with description
 * { "name": "Frontend Platform", "description": "All UI/UX work for the consumer app" }
 */
export const CreateProjectBodySchema = z.object({
  name:        z.string().min(1).max(100).trim(),
  description: z.string().max(500).trim().optional(),
});

export type CreateProjectBody = z.infer<typeof CreateProjectBodySchema>;

// ---------------------------------------------------------------------------
// PATCH /projects/:id
// ---------------------------------------------------------------------------

/**
 * @example rename only
 * { "name": "Payments Platform" }
 *
 * @example update description
 * { "description": "Handles all payment flows" }
 */
export const UpdateProjectBodySchema = z.object({
  name:        z.string().min(1).max(100).trim().optional(),
  description: z.string().max(500).trim().nullable().optional(),
}).refine(v => Object.keys(v).length > 0, { message: 'At least one field required.' });

export type UpdateProjectBody = z.infer<typeof UpdateProjectBodySchema>;

// ---------------------------------------------------------------------------
// POST /projects/:id/members
// ---------------------------------------------------------------------------

/**
 * @example
 * { "membership_id": "3fa85f64-5717-4562-b3fc-2c963f66afa6" }
 */
export const AddProjectMemberBodySchema = z.object({
  membership_id: z.string().uuid(),
});

export type AddProjectMemberBody = z.infer<typeof AddProjectMemberBodySchema>;

// ---------------------------------------------------------------------------
// POST /projects/:id/repositories
// ---------------------------------------------------------------------------

/**
 * @example
 * { "repository_id": "a1b2c3d4-e5f6-7890-abcd-ef1234567890" }
 */
export const AddProjectRepoBodySchema = z.object({
  repository_id: z.string().uuid(),
});

export type AddProjectRepoBody = z.infer<typeof AddProjectRepoBodySchema>;

// ---------------------------------------------------------------------------
// List query params
// ---------------------------------------------------------------------------

export const ListProjectsQuerySchema = z.object({
  status:    ProjectStatusSchema.optional(),
  cursor:    z.string().optional(),
  page_size: z.coerce.number().int().min(1).max(100).optional().default(50),
});

export type ListProjectsQuery = z.infer<typeof ListProjectsQuerySchema>;

// ---------------------------------------------------------------------------
// Response schemas
// ---------------------------------------------------------------------------

export const ProjectResponseSchema = z.object({
  id:           z.string().uuid(),
  workspace_id: z.string().uuid(),
  name:         z.string(),
  description:  z.string().nullable(),
  status:       ProjectStatusSchema,
  delete_at:    z.string().datetime().nullable(),
  archived_at:  z.string().datetime().nullable(),
  member_count: z.number().int(),
  repo_count:   z.number().int(),
  created_at:   z.string().datetime(),
  updated_at:   z.string().datetime(),
});

export type ProjectResponse = z.infer<typeof ProjectResponseSchema>;

export const ProjectListResponseSchema = z.object({
  items:      z.array(ProjectResponseSchema),
  nextCursor: z.string().nullable(),
});

export const ProjectMemberResponseSchema = z.object({
  project_id:        z.string().uuid(),
  membership_id:     z.string().uuid(),
  user_id:           z.string().uuid(),
  role:              z.enum(['admin', 'manager', 'developer']),
  membership_status: z.enum(['active', 'invited', 'removed']),
  /** Null when workspace.pseudonymise = true. */
  full_name:         z.string().nullable(),
  /** Null when workspace.pseudonymise = true. */
  email:             z.string().nullable(),
  added_by:          z.string().uuid(),
  added_at:          z.string().datetime(),
});

export type ProjectMemberResponse = z.infer<typeof ProjectMemberResponseSchema>;

export const ProjectRepoResponseSchema = z.object({
  project_id:              z.string().uuid(),
  repository_id:           z.string().uuid(),
  platform:                z.enum(['github', 'gitlab']),
  repository_name:         z.string(),
  repository_description:  z.string().nullable(),
  html_url:                z.string().url().nullable(),
  is_archived:             z.boolean(),
  monitored:               z.boolean(),
  repository_health:       z.enum(['healthy', 'degraded', 'failed']),
  added_by:                z.string().uuid(),
  added_at:                z.string().datetime(),
});

export type ProjectRepoResponse = z.infer<typeof ProjectRepoResponseSchema>;
