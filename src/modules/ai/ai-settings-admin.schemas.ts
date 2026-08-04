/**
 * ai-settings-admin.schemas.ts — Zod schemas for Module 11.6 AI Settings
 * admin endpoints.
 *
 * Extends the Module 4.1 schemas with monthly cost tracking fields
 * (migration 0063: monthly_cost_cap_cents, current_month_cost_cents,
 * cost_alert_threshold_pct, last_cost_reset_at).
 *
 * No ConsentGuard — workspace-level configuration only (Rules §4.2.1).
 */

import { z } from 'zod';

// ── AI Settings (admin full view) ─────────────────────────────────────────────

/**
 * Full admin response for GET /api/v1/workspaces/:id/ai-settings.
 * Includes both daily (M4.1) and monthly (M11.6) cost fields.
 *
 * @example
 * {
 *   "workspace_id": "ws-uuid",
 *   "ai_enabled": true,
 *   "provider_key": "anthropic",
 *   "insight_frequency": "daily",
 *   "insight_sensitivity": "standard",
 *   "daily_cost_cap_usd_cents": 1000,
 *   "monthly_cost_cap_cents": 500000,
 *   "current_month_cost_cents": 12400,
 *   "cost_alert_threshold_pct": 80,
 *   "last_cost_reset_at": "2026-07-01T00:00:00.000Z",
 *   "updated_at": "2026-07-08T09:00:00.000Z"
 * }
 */
export const AdminAiSettingsResponseSchema = z.object({
  workspace_id:              z.string().uuid(),
  ai_enabled:                z.boolean(),
  provider_key:              z.string(),
  insight_frequency:         z.enum(['daily', 'weekly', 'both']),
  insight_sensitivity:       z.enum(['conservative', 'standard']),
  /** Daily AI cost cap in USD cents (M4.1 field, Rules §5.6.4). */
  daily_cost_cap_usd_cents:  z.number().int().positive(),
  /** Monthly AI cost cap in USD cents (M11.6 field). Default $5,000 = 500000. */
  monthly_cost_cap_cents:    z.number().int().positive(),
  /** Running tally of AI spend for the current calendar month (USD cents). */
  current_month_cost_cents:  z.number().int().min(0),
  /** Percentage of monthly cap at which the ai_cost_alert notification fires. */
  cost_alert_threshold_pct:  z.number().int().min(50).max(100),
  /** Timestamp of the most recent monthly cost reset. */
  last_cost_reset_at:        z.string().datetime(),
  updated_at:                z.string().datetime(),
});

export type AdminAiSettingsResponse = z.infer<typeof AdminAiSettingsResponseSchema>;

// ── PATCH /workspaces/:id/ai-settings ─────────────────────────────────────────

/**
 * Body for PATCH /api/v1/workspaces/:id/ai-settings.
 * All fields optional — partial update, read-modify-write at service layer.
 * Admin-only.
 *
 * @example toggle AI off
 * { "ai_enabled": false }
 *
 * @example raise monthly cap and lower alert threshold
 * { "monthly_cost_cap_cents": 1000000, "cost_alert_threshold_pct": 70 }
 *
 * @example switch to weekly insights with conservative tone
 * { "insight_frequency": "weekly", "insight_sensitivity": "conservative" }
 */
export const PatchAiSettingsBodySchema = z.object({
  ai_enabled:               z.boolean().optional(),
  provider_key:             z.enum(['anthropic', 'mock']).optional(),
  insight_frequency:        z.enum(['daily', 'weekly', 'both']).optional(),
  insight_sensitivity:      z.enum(['conservative', 'standard']).optional(),
  daily_cost_cap_usd_cents: z.number().int().positive().max(1_000_000).optional(),
  monthly_cost_cap_cents:   z.number().int().positive().max(100_000_000).optional(),
  cost_alert_threshold_pct: z.number().int().min(50).max(100).optional(),
}).refine((b) => Object.keys(b).length > 0, {
  message: 'At least one field must be provided.',
});

export type PatchAiSettingsBody = z.infer<typeof PatchAiSettingsBodySchema>;

// ── Score weights ─────────────────────────────────────────────────────────────

/** Default sub-score weights per PRD §3.6. */
export const DEFAULT_SCORE_WEIGHTS = {
  consistency_w:          0.25,
  depth_w:                0.20,
  message_quality_w:      0.20,
  review_participation_w: 0.20,
  spread_w:               0.15,
} as const;

/**
 * Response for GET /api/v1/workspaces/:id/score-weights.
 *
 * @example
 * {
 *   "workspace_id": "ws-uuid",
 *   "consistency_w": 0.25,
 *   "depth_w": 0.20,
 *   "message_quality_w": 0.20,
 *   "review_participation_w": 0.20,
 *   "spread_w": 0.15,
 *   "defaults": { "consistency_w": 0.25, ... },
 *   "updated_at": "2026-07-08T09:00:00.000Z"
 * }
 */
export const ScoreWeightsResponseSchema = z.object({
  workspace_id:           z.string().uuid(),
  consistency_w:          z.number().min(0).max(1),
  depth_w:                z.number().min(0).max(1),
  message_quality_w:      z.number().min(0).max(1),
  review_participation_w: z.number().min(0).max(1),
  spread_w:               z.number().min(0).max(1),
  /** The PRD default weights — shown for admin reference. */
  defaults: z.object({
    consistency_w:          z.number(),
    depth_w:                z.number(),
    message_quality_w:      z.number(),
    review_participation_w: z.number(),
    spread_w:               z.number(),
  }),
  updated_at: z.string().datetime(),
});

export type ScoreWeightsResponse = z.infer<typeof ScoreWeightsResponseSchema>;

/**
 * Body for PATCH /api/v1/workspaces/:id/score-weights.
 * All five weights MUST be provided; Zod validates sum = 1.0 ± 0.001.
 * Growth plan only (PRD §12.1 — "Custom metric weights").
 *
 * Weight change takes effect on the NEXT score computation run —
 * existing scores remain pinned to the weights_used snapshot (PRD §3.6).
 *
 * @example increase consistency weight
 * {
 *   "consistency_w": 0.30,
 *   "depth_w": 0.20,
 *   "message_quality_w": 0.20,
 *   "review_participation_w": 0.15,
 *   "spread_w": 0.15
 * }
 */
export const PatchScoreWeightsBodySchema = z.object({
  consistency_w:          z.number().gt(0).lte(1),
  depth_w:                z.number().gt(0).lte(1),
  message_quality_w:      z.number().gt(0).lte(1),
  review_participation_w: z.number().gt(0).lte(1),
  spread_w:               z.number().gt(0).lte(1),
}).refine(
  (b) => Math.abs(b.consistency_w + b.depth_w + b.message_quality_w + b.review_participation_w + b.spread_w - 1.0) <= 0.001,
  { message: 'Weights must sum to 1.0 (tolerance ±0.001).' },
);

export type PatchScoreWeightsBody = z.infer<typeof PatchScoreWeightsBodySchema>;

// ── AI feedback summary ───────────────────────────────────────────────────────

/**
 * One row per (prompt_key, prompt_version) — used for prompt tuning.
 */
export const FeedbackSummaryRowSchema = z.object({
  prompt_key:      z.string().nullable(),
  prompt_version:  z.string().nullable(),
  total_insights:  z.number().int().nonnegative(),
  feedback_count:  z.number().int().nonnegative(),
  accurate_count:  z.number().int().nonnegative(),
  inaccurate_count: z.number().int().nonnegative(),
  /** Accuracy rate 0–1, or null when no feedback recorded. */
  accuracy_rate:   z.number().min(0).max(1).nullable(),
});

export type FeedbackSummaryRow = z.infer<typeof FeedbackSummaryRowSchema>;

/**
 * Response for GET /api/v1/workspaces/:id/ai-feedback-summary.
 *
 * @example
 * {
 *   "workspace_id": "ws-uuid",
 *   "total_insights": 420,
 *   "accurate_count": 310,
 *   "inaccurate_count": 40,
 *   "feedback_rate": 0.833,
 *   "by_prompt": [
 *     {
 *       "prompt_key": "team_insights",
 *       "prompt_version": "v2",
 *       "total_insights": 90,
 *       "feedback_count": 25,
 *       "accurate_count": 22,
 *       "inaccurate_count": 3,
 *       "accuracy_rate": 0.88
 *     }
 *   ]
 * }
 */
export const AiFeedbackSummaryResponseSchema = z.object({
  workspace_id:     z.string().uuid(),
  /** Total insights generated across all prompts. */
  total_insights:   z.number().int().nonnegative(),
  /** Total insights with any manager feedback. */
  feedback_count:   z.number().int().nonnegative(),
  accurate_count:   z.number().int().nonnegative(),
  inaccurate_count: z.number().int().nonnegative(),
  /** Overall accuracy rate (accurate / feedback_count), or null when no feedback. */
  overall_accuracy_rate: z.number().min(0).max(1).nullable(),
  /** Per-prompt breakdown for prompt-tuning analysis. */
  by_prompt: z.array(FeedbackSummaryRowSchema),
});

export type AiFeedbackSummaryResponse = z.infer<typeof AiFeedbackSummaryResponseSchema>;
