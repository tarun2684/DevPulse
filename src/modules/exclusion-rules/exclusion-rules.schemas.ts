/**
 * Zod schemas for the exclusion-rules module (PRD §1.8).
 *
 * Three filter types:
 *   path       — glob pattern for file paths
 *   extension  — dot-prefixed file extension
 *   min_lines  — minimum net lines changed per commit (default effective: 1)
 *
 * Scope:
 *   No repository_id → global (applies to all repos in the workspace)
 *   With repository_id → per-repo only
 *
 * No consent guard — exclusion rules are workspace configuration, not
 * individual developer data.
 */

import { z } from 'zod';

// ---------------------------------------------------------------------------
// Rule type
// ---------------------------------------------------------------------------

export const ExclusionRuleTypeSchema = z.enum(['path', 'extension', 'min_lines']);
export type ExclusionRuleType = z.infer<typeof ExclusionRuleTypeSchema>;

// ---------------------------------------------------------------------------
// POST /workspaces/:wsId/exclusion-rules
// ---------------------------------------------------------------------------

/**
 * Discriminated union — value validation depends on type.
 *
 * @example path (glob pattern)
 * { "type": "path", "value": "package-lock.json", "description": "npm lock file" }
 *
 * @example path (glob, all generated files)
 * { "type": "path", "value": "**\/*.generated.ts" }
 *
 * @example extension
 * { "type": "extension", "value": ".lock", "description": "All package manager lock files" }
 *
 * @example min_lines (global scope — no repository_id)
 * { "type": "min_lines", "value": "5", "description": "Skip trivially small commits" }
 *
 * @example min_lines (per-repo scope)
 * { "type": "min_lines", "value": "10", "repository_id": "uuid" }
 */
export const CreateExclusionRuleBodySchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('path'),
    /**
     * Glob pattern.  Supports * (any chars except /) and ** (any chars).
     * Examples: "package-lock.json", "**\/*.min.js", "dist/**", "*.pb.go"
     */
    value:         z.string().min(1).max(500).trim(),
    repository_id: z.string().uuid().optional(),
    description:   z.string().max(500).optional(),
  }),
  z.object({
    type: z.literal('extension'),
    /**
     * File extension, MUST start with a dot.
     * Examples: ".lock", ".min.js", ".pb.go", ".generated.ts"
     */
    value:         z.string()
                    .regex(/^\.[a-zA-Z0-9._-]+$/, 'Extension must start with a dot and contain only alphanumeric chars, dots, underscores, or hyphens.')
                    .max(50),
    repository_id: z.string().uuid().optional(),
    description:   z.string().max(500).optional(),
  }),
  z.object({
    type: z.literal('min_lines'),
    /**
     * Minimum net lines changed threshold.  Commits with fewer total net
     * lines (after path/extension filters) are excluded from metrics.
     * Must be a positive integer ≥ 1.
     * Default effective value when no rule is set: 1 (include all commits).
     */
    value:         z.string()
                    .regex(/^\d+$/, 'min_lines value must be a positive integer string.')
                    .refine(v => parseInt(v, 10) >= 1, { message: 'min_lines must be at least 1.' }),
    repository_id: z.string().uuid().optional(),
    description:   z.string().max(500).optional(),
  }),
]);

export type CreateExclusionRuleBody = z.infer<typeof CreateExclusionRuleBodySchema>;

// ---------------------------------------------------------------------------
// GET query params
// ---------------------------------------------------------------------------

/**
 * Filter params for listing exclusion rules.
 * scope: 'global' = only workspace-wide rules (repository_id IS NULL)
 *        'per_repo' = only repository-scoped rules
 *        omitted = all rules
 */
export const ListExclusionRulesQuerySchema = z.object({
  type:          ExclusionRuleTypeSchema.optional(),
  scope:         z.enum(['global', 'per_repo']).optional(),
  repository_id: z.string().uuid().optional(),
});

export type ListExclusionRulesQuery = z.infer<typeof ListExclusionRulesQuerySchema>;

export const EffectiveRulesQuerySchema = z.object({
  repository_id: z.string().uuid(),
});

// ---------------------------------------------------------------------------
// Response schema
// ---------------------------------------------------------------------------

export const ExclusionRuleResponseSchema = z.object({
  id:            z.string().uuid(),
  workspace_id:  z.string().uuid(),
  repository_id: z.string().uuid().nullable(),
  type:          ExclusionRuleTypeSchema,
  value:         z.string(),
  description:   z.string().nullable(),
  created_by:    z.string().uuid(),
  created_at:    z.string().datetime(),
  /** Derived convenience field: 'global' when repository_id is null, else 'per_repo'. */
  scope:         z.enum(['global', 'per_repo']),
});

export type ExclusionRuleResponse = z.infer<typeof ExclusionRuleResponseSchema>;
