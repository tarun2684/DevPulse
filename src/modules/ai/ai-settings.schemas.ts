/**
 * Zod schemas for the AI settings module (PRD §4.1, migration 0024).
 *
 * Workspace-level configuration only — no individual developer data, so no
 * ConsentGuard is applied to these endpoints (Rules §4.2.1).
 *
 * provider_key is config-only (Rules §9.4): the set of valid values here
 * must match ProviderFactory's VALID_PROVIDER_KEYS.
 */

import { z } from 'zod';

// ---------------------------------------------------------------------------
// Enums
// ---------------------------------------------------------------------------

export const InsightFrequencySchema = z.enum(['daily', 'weekly', 'both']);
export type InsightFrequency = z.infer<typeof InsightFrequencySchema>;

export const InsightSensitivitySchema = z.enum(['conservative', 'standard']);
export type InsightSensitivity = z.infer<typeof InsightSensitivitySchema>;

export const AiProviderKeySchema = z.enum(['anthropic', 'mock']);
export type AiProviderKeyInput = z.infer<typeof AiProviderKeySchema>;

// ---------------------------------------------------------------------------
// GET /workspaces/:wsId/ai/settings — response
// ---------------------------------------------------------------------------

/**
 * @example
 * {
 *   "workspace_id": "b3c1f7e0-...",
 *   "ai_enabled": true,
 *   "provider_key": "anthropic",
 *   "insight_frequency": "daily",
 *   "insight_sensitivity": "standard",
 *   "daily_cost_cap_usd_cents": 1000,
 *   "updated_at": "2026-06-12T08:00:00.000Z"
 * }
 */
export const AiSettingsResponseSchema = z.object({
  workspace_id:             z.string().uuid(),
  ai_enabled:               z.boolean(),
  provider_key:             z.string(),
  insight_frequency:        InsightFrequencySchema,
  insight_sensitivity:      InsightSensitivitySchema,
  /** USD cents (Rules §5.6.4). $10.00 = 1000. */
  daily_cost_cap_usd_cents: z.number().int().positive(),
  updated_at:               z.string().datetime(),
});

export type AiSettingsResponse = z.infer<typeof AiSettingsResponseSchema>;

// ---------------------------------------------------------------------------
// PATCH /workspaces/:wsId/ai/settings — request
// ---------------------------------------------------------------------------

/**
 * All fields optional — partial update, read-modify-write at the service
 * layer. Admin-only (enforced by route middleware).
 *
 * @example disable AI for the workspace
 * { "ai_enabled": false }
 *
 * @example switch to the mock provider for a CI smoke test workspace
 * { "provider_key": "mock" }
 *
 * @example raise the daily cost cap to $25/day and switch to weekly insights
 * { "daily_cost_cap_usd_cents": 2500, "insight_frequency": "weekly" }
 *
 * @example set conservative tone
 * { "insight_sensitivity": "conservative" }
 */
export const UpdateAiSettingsBodySchema = z.object({
  ai_enabled:               z.boolean().optional(),
  provider_key:             AiProviderKeySchema.optional(),
  insight_frequency:        InsightFrequencySchema.optional(),
  insight_sensitivity:      InsightSensitivitySchema.optional(),
  daily_cost_cap_usd_cents: z.number().int().positive().max(1_000_000).optional(),
}).refine((body) => Object.keys(body).length > 0, {
  message: 'At least one field must be provided.',
});

export type UpdateAiSettingsBody = z.infer<typeof UpdateAiSettingsBodySchema>;

// ---------------------------------------------------------------------------
// GET /workspaces/:wsId/ai/usage — response
// ---------------------------------------------------------------------------

/**
 * @example
 * {
 *   "items": [
 *     { "date": "2026-06-12", "provider_key": "anthropic", "call_count": 142, "estimated_cost_usd_cents": 87 }
 *   ],
 *   "daily_cost_cap_usd_cents": 1000,
 *   "today_cost_usd_cents": 87,
 *   "cap_alert": false
 * }
 */
export const AiUsageResponseSchema = z.object({
  items: z.array(z.object({
    date:                     z.string(),
    provider_key:             z.string(),
    call_count:               z.number().int().nonnegative(),
    estimated_cost_usd_cents: z.number().int().nonnegative(),
  })),
  daily_cost_cap_usd_cents: z.number().int().positive(),
  /** Sum of estimated_cost_usd_cents across providers for CURRENT_DATE. */
  today_cost_usd_cents:     z.number().int().nonnegative(),
  /** True when today_cost_usd_cents >= 80% of daily_cost_cap_usd_cents (Rules §9.10). */
  cap_alert:                z.boolean(),
});

export type AiUsageResponse = z.infer<typeof AiUsageResponseSchema>;

/**
 * Query params for GET /workspaces/:wsId/ai/usage.
 * Defaults to the last 7 days when omitted.
 *
 * @example last 30 days
 * GET /api/v1/workspaces/ws-uuid/ai/usage?from=2026-05-13&to=2026-06-12
 */
export const AiUsageQuerySchema = z.object({
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'from must be YYYY-MM-DD').optional(),
  to:   z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'to must be YYYY-MM-DD').optional(),
});

export type AiUsageQuery = z.infer<typeof AiUsageQuerySchema>;

// ---------------------------------------------------------------------------
// POST /workspaces/:wsId/ai/test — request/response
// ---------------------------------------------------------------------------

/**
 * Admin-only smoke test: runs classifyCommit against the workspace's active
 * provider with a fixed sample prompt and returns the raw result, without
 * persisting anything. Used to verify provider connectivity after a
 * provider_key change (Rules §9.4).
 *
 * @example
 * { "sample_message": "fix: correct off-by-one error in pagination" }
 */
export const TestAiProviderBodySchema = z.object({
  sample_message: z.string().min(1).max(500),
});

export type TestAiProviderBody = z.infer<typeof TestAiProviderBodySchema>;

/**
 * @example
 * {
 *   "provider_key": "anthropic",
 *   "model_version": "claude-haiku-4-5-20251001",
 *   "classification": { "tag": "bugfix", "confidence": 0.93 }
 * }
 */
export const TestAiProviderResponseSchema = z.object({
  provider_key:  z.string(),
  model_version: z.string(),
  classification: z.object({
    tag:        z.enum(['feature', 'bugfix', 'refactor', 'test', 'docs', 'chore']),
    confidence: z.number().min(0).max(1),
  }),
});

export type TestAiProviderResponse = z.infer<typeof TestAiProviderResponseSchema>;
