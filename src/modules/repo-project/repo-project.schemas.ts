/**
 * Zod schemas for Module 11.4 — Repository and Project Management.
 * All admin endpoints. Consent guard on paths that reveal individual-level data.
 */

import { z } from 'zod';

// ── Shared ────────────────────────────────────────────────────────────────────

const UuidParam = z.string().uuid();

// ── Repositories ──────────────────────────────────────────────────────────────

export const ListRepositoriesQuerySchema = z.object({
  platform:             z.enum(['github', 'gitlab']).optional(),
  monitored:            z.enum(['true', 'false']).transform((v) => v === 'true').optional(),
  include_archived:     z.enum(['true', 'false']).transform((v) => v === 'true').optional(),
  include_disconnected: z.enum(['true', 'false']).transform((v) => v === 'true').optional(),
  search:               z.string().max(100).optional(),
  cursor:               z.string().optional(),
  limit:                z.coerce.number().int().min(1).max(200).default(50),
});
export type ListRepositoriesQuery = z.infer<typeof ListRepositoriesQuerySchema>;

export const PatchRepositoryBodySchema = z.object({
  monitored: z.boolean(),
});
export type PatchRepositoryBody = z.infer<typeof PatchRepositoryBodySchema>;

export const RepositoryDetailSchema = z.object({
  id:                       z.string().uuid(),
  workspace_id:             z.string().uuid(),
  integration_id:           z.string().uuid(),
  integration_account_name: z.string(),
  platform:                 z.string(),
  external_id:              z.string(),
  name:                     z.string(),
  description:              z.string().nullable(),
  default_branch:           z.string().nullable(),
  html_url:                 z.string().nullable(),
  is_archived:              z.boolean(),
  is_fork:                  z.boolean(),
  is_private:               z.boolean(),
  monitored:                z.boolean(),
  unmonitored_at:           z.string().datetime().nullable(),
  last_sync_at:             z.string().datetime().nullable(),
  health:                   z.enum(['healthy', 'degraded', 'failed']).nullable(),
  created_at:               z.string().datetime(),
  updated_at:               z.string().datetime(),
});
export type RepositoryDetail = z.infer<typeof RepositoryDetailSchema>;

export const RepositoryListResponseSchema = z.object({
  items:      z.array(RepositoryDetailSchema),
  nextCursor: z.string().nullable(),
});
export type RepositoryListResponse = z.infer<typeof RepositoryListResponseSchema>;

export const PatchRepositoryResponseSchema = z.object({
  repository: RepositoryDetailSchema,
  backfill_enqueued: z.boolean(),
});

export const DeleteRepositoryResponseSchema = z.object({
  repository_id: z.string().uuid(),
  deleted:       z.boolean(),
});

// ── Projects ──────────────────────────────────────────────────────────────────

export const ListProjectsQuerySchema = z.object({
  status: z.enum(['active', 'archived', 'pending_delete']).optional(),
  cursor: z.string().optional(),
  limit:  z.coerce.number().int().min(1).max(100).default(25),
});
export type ListProjectsQuery = z.infer<typeof ListProjectsQuerySchema>;

export const CreateProjectBodySchema = z.object({
  name:        z.string().min(1).max(120).trim(),
  description: z.string().max(500).trim().optional(),
});
export type CreateProjectBody = z.infer<typeof CreateProjectBodySchema>;

export const PatchProjectBodySchema = z.object({
  name:           z.string().min(1).max(120).trim().optional(),
  description:    z.string().max(500).trim().nullable().optional(),
  /** Desired full set of repository IDs — triggers add/remove diff. */
  repository_ids: z.array(z.string().uuid()).optional(),
  /** Desired full set of membership IDs — triggers add/remove diff. */
  member_ids:     z.array(z.string().uuid()).optional(),
});
export type PatchProjectBody = z.infer<typeof PatchProjectBodySchema>;

export const ProjectMemberSchema = z.object({
  membership_id:     z.string().uuid(),
  user_id:           z.string().uuid(),
  role:              z.string(),
  membership_status: z.string(),
  email:             z.string().nullable(),
  full_name:         z.string().nullable(),
  added_by:          z.string().uuid().nullable(),
  added_at:          z.string().datetime(),
});

export const ProjectRepoSchema = z.object({
  repository_id:          z.string().uuid(),
  platform:               z.string(),
  external_id:            z.string(),
  repository_name:        z.string(),
  repository_description: z.string().nullable(),
  html_url:               z.string().nullable(),
  is_archived:            z.boolean(),
  monitored:              z.boolean(),
  repository_health:      z.enum(['healthy', 'degraded', 'failed']).nullable(),
  added_by:               z.string().uuid().nullable(),
  added_at:               z.string().datetime(),
});

export const ProjectDetailSchema = z.object({
  id:           z.string().uuid(),
  workspace_id: z.string().uuid(),
  name:         z.string(),
  description:  z.string().nullable(),
  status:       z.enum(['active', 'archived', 'pending_delete']),
  delete_at:    z.string().datetime().nullable(),
  archived_at:  z.string().datetime().nullable(),
  created_at:   z.string().datetime(),
  updated_at:   z.string().datetime(),
  member_count: z.number().int(),
  repo_count:   z.number().int(),
  members:      z.array(ProjectMemberSchema).optional(),
  repos:        z.array(ProjectRepoSchema).optional(),
});
export type ProjectDetail = z.infer<typeof ProjectDetailSchema>;

export const ProjectListResponseSchema = z.object({
  items:      z.array(ProjectDetailSchema),
  nextCursor: z.string().nullable(),
});
export type ProjectListResponse = z.infer<typeof ProjectListResponseSchema>;

export const CreateProjectResponseSchema = z.object({
  project: ProjectDetailSchema,
});

export const PatchProjectResponseSchema = z.object({
  project:      ProjectDetailSchema,
  repos_added:   z.number().int(),
  repos_removed: z.number().int(),
  members_added:   z.number().int(),
  members_removed: z.number().int(),
});

export const ArchiveProjectResponseSchema = z.object({
  project_id:  z.string().uuid(),
  status:      z.literal('archived'),
  archived_at: z.string().datetime(),
});

export const DeleteProjectResponseSchema = z.object({
  project_id: z.string().uuid(),
  status:     z.literal('pending_delete'),
  delete_at:  z.string().datetime(),
});

export const RestoreProjectResponseSchema = z.object({
  project_id: z.string().uuid(),
  status:     z.literal('active'),
});

// ── Exclusion Rules ───────────────────────────────────────────────────────────

export const ListExclusionRulesQuerySchema = z.object({
  type:          z.enum(['path', 'extension', 'min_lines']).optional(),
  scope:         z.enum(['global', 'per_repo']).optional(),
  repository_id: z.string().uuid().optional(),
});
export type ListExclusionRulesQuery = z.infer<typeof ListExclusionRulesQuerySchema>;

export const CreateExclusionRuleBodySchema = z.object({
  repository_id: z.string().uuid().optional(),
  type:          z.enum(['path', 'extension', 'min_lines']),
  value:         z.string().min(1).max(500),
  description:   z.string().max(300).optional(),
});
export type CreateExclusionRuleBody = z.infer<typeof CreateExclusionRuleBodySchema>;

export const ExclusionRuleSchema = z.object({
  id:            z.string().uuid(),
  workspace_id:  z.string().uuid(),
  repository_id: z.string().uuid().nullable(),
  type:          z.enum(['path', 'extension', 'min_lines']),
  value:         z.string(),
  description:   z.string().nullable(),
  created_by:    z.string().uuid(),
  created_at:    z.string().datetime(),
});

export const ExclusionRuleListResponseSchema = z.object({
  items: z.array(ExclusionRuleSchema),
});

export const CreateExclusionRuleResponseSchema = z.object({
  rule: ExclusionRuleSchema,
});

export const DeleteExclusionRuleResponseSchema = z.object({
  rule_id: z.string().uuid(),
  deleted: z.boolean(),
});
