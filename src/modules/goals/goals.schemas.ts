/**
 * goals.schemas.ts — Module 9.4 Personal Goal Setting (PRD §9.4).
 *
 * Personal goals are STRICTLY PRIVATE — no manager or admin visibility.
 * Growth plan only.  All /me/goals* endpoints derive membership_id from
 * the authenticated session (same pattern as /me/dashboard).
 *
 * Rules §8.3.1 — Zod validation at every controller boundary.
 * Rules §8.1.5 — responses projected through Zod before returning.
 */

import { z } from 'zod';

// ---------------------------------------------------------------------------
// Goal kind and period type enums
// ---------------------------------------------------------------------------

export const GoalKindSchema = z.enum([
  'commit_frequency',
  'pr_review_count',
  'active_days',
  'commit_context_score',
  'custom',
]);
export type GoalKind = z.infer<typeof GoalKindSchema>;

export const GoalPeriodTypeSchema = z.enum(['weekly', 'monthly']);
export type GoalPeriodType = z.infer<typeof GoalPeriodTypeSchema>;

export const GoalStatusSchema = z.enum(['active', 'completed', 'abandoned']);
export type GoalStatus = z.infer<typeof GoalStatusSchema>;

// ---------------------------------------------------------------------------
// Target JSONB — kind-specific shapes (Zod discriminated union)
// ---------------------------------------------------------------------------

const CommitFrequencyTargetSchema = z.object({
  per_week: z.number().int().min(1).max(500),
});

const PrReviewCountTargetSchema = z.object({
  count: z.number().int().min(1).max(1000),
});

const ActiveDaysTargetSchema = z.object({
  per_week: z.number().int().min(1).max(7),
});

const CommitContextScoreTargetSchema = z.object({
  minimum: z.number().min(0).max(100),
});

const CustomTargetSchema = z.object({
  label: z.string().min(1).max(120),
  value: z.number().min(0),
});

/**
 * Discriminated union for target shape validation.
 * The `kind` field from the outer body selects the branch.
 */
export const GoalTargetByKindSchema = z.discriminatedUnion('_kind', [
  z.object({ _kind: z.literal('commit_frequency'), ...CommitFrequencyTargetSchema.shape }),
  z.object({ _kind: z.literal('pr_review_count'),  ...PrReviewCountTargetSchema.shape }),
  z.object({ _kind: z.literal('active_days'),       ...ActiveDaysTargetSchema.shape }),
  z.object({ _kind: z.literal('commit_context_score'), ...CommitContextScoreTargetSchema.shape }),
  z.object({ _kind: z.literal('custom'),            ...CustomTargetSchema.shape }),
]);

// ---------------------------------------------------------------------------
// Progress JSONB schema (read-only, written by worker)
// ---------------------------------------------------------------------------

export const GoalProgressSchema = z.object({
  current_value:    z.number(),
  percent_complete: z.number(),
  on_track:         z.boolean(),
}).nullable();
export type GoalProgress = z.infer<typeof GoalProgressSchema>;

// ---------------------------------------------------------------------------
// Goal response schema (single goal row)
// ---------------------------------------------------------------------------

/**
 * @example
 * {
 *   "id": "uuid",
 *   "kind": "commit_frequency",
 *   "target": { "per_week": 10 },
 *   "periodType": "weekly",
 *   "periodStart": "2026-06-30",
 *   "periodEnd": "2026-07-06",
 *   "progress": { "current_value": 6, "percent_complete": 60, "on_track": true },
 *   "status": "active",
 *   "completedAt": null,
 *   "createdAt": "2026-07-02T10:00:00Z",
 *   "updatedAt": "2026-07-02T18:30:00Z"
 * }
 */
export const GoalSchema = z.object({
  id:                  z.string().uuid(),
  kind:                GoalKindSchema,
  target:              z.record(z.string(), z.unknown()),
  periodType:          GoalPeriodTypeSchema,
  periodStart:         z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  periodEnd:           z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  progress:            GoalProgressSchema,
  status:              GoalStatusSchema,
  completedAt:         z.string().datetime().nullable(),
  createdAt:           z.string().datetime(),
  updatedAt:           z.string().datetime(),
});
export type Goal = z.infer<typeof GoalSchema>;

// ---------------------------------------------------------------------------
// Request schemas
// ---------------------------------------------------------------------------

/**
 * POST /api/v1/workspaces/:workspaceId/me/goals
 * `period_start` defaults: Monday of current week (weekly) / first of month (monthly).
 *
 * @example
 * // weekly commit frequency goal
 * { "kind": "commit_frequency", "target": { "per_week": 10 }, "periodType": "weekly" }
 *
 * @example
 * // monthly active days goal
 * { "kind": "active_days", "target": { "per_week": 4 }, "periodType": "monthly" }
 *
 * @example
 * // custom goal
 * { "kind": "custom", "target": { "label": "Write ADR", "value": 1 }, "periodType": "weekly" }
 */
export const CreateGoalBodySchema = z
  .object({
    kind:        GoalKindSchema,
    target:      z.record(z.string(), z.unknown()),
    periodType:  GoalPeriodTypeSchema,
    /** Optional: ISO date YYYY-MM-DD.  Service defaults to Monday or 1st of month. */
    periodStart: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/, 'periodStart must be YYYY-MM-DD')
      .optional(),
  });
export type CreateGoalBody = z.infer<typeof CreateGoalBodySchema>;

/**
 * PATCH /api/v1/workspaces/:workspaceId/me/goals/:id
 * Kind is immutable — cannot be changed.
 *
 * @example
 * // increase target
 * { "target": { "per_week": 15 } }
 *
 * @example
 * // extend the period
 * { "periodStart": "2026-07-07", "periodEnd": "2026-07-13" }
 */
export const UpdateGoalBodySchema = z.object({
  target:      z.record(z.string(), z.unknown()).optional(),
  periodStart: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  periodEnd:   z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
});
export type UpdateGoalBody = z.infer<typeof UpdateGoalBodySchema>;

// ---------------------------------------------------------------------------
// Query params for GET /me/goals
// ---------------------------------------------------------------------------

export const ListGoalsQuerySchema = z.object({
  kind:        GoalKindSchema.optional(),
  status:      GoalStatusSchema.optional(),
  periodStart: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  limit:       z.coerce.number().int().min(1).max(100).default(50),
  offset:      z.coerce.number().int().min(0).default(0),
});
export type ListGoalsQuery = z.infer<typeof ListGoalsQuerySchema>;

// ---------------------------------------------------------------------------
// List response
// ---------------------------------------------------------------------------

export const ListGoalsResponseSchema = z.object({
  items: z.array(GoalSchema),
});
export type ListGoalsResponse = z.infer<typeof ListGoalsResponseSchema>;

// ---------------------------------------------------------------------------
// Preferences schemas (ai_encouragement_opt_in toggle)
// ---------------------------------------------------------------------------

/**
 * GET /api/v1/workspaces/:workspaceId/me/preferences
 *
 * @example
 * { "aiEncouragementOptIn": false }
 */
export const MePreferencesSchema = z.object({
  aiEncouragementOptIn: z.boolean(),
});
export type MePreferences = z.infer<typeof MePreferencesSchema>;

/**
 * PATCH /api/v1/workspaces/:workspaceId/me/preferences
 *
 * @example
 * { "aiEncouragementOptIn": true }
 */
export const UpdatePreferencesBodySchema = z.object({
  aiEncouragementOptIn: z.boolean(),
});
export type UpdatePreferencesBody = z.infer<typeof UpdatePreferencesBodySchema>;
