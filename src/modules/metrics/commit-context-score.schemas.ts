/**
 * commit-context-score.schemas.ts — Zod schemas for Module 3.6 API.
 *
 * Visibility rules (PRD §3.6 / Rules §4.2):
 *   - Developer always receives full breakdown (Transparency Mode, Module 9).
 *   - Manager with individual consent → full breakdown.
 *   - Manager without consent → trend_only (score + trend_7d + trend_30d only).
 *
 * The discriminated union on `visibility` carries the response shape:
 *   { visibility: 'full',       score, consistency, depth, ... }
 *   { visibility: 'trend_only', score, trend7d, trend30d }
 *
 * These shapes are enforced in the controller via ConsentGuard at READ time.
 */

import { z } from 'zod';

// ---------------------------------------------------------------------------
// Query params
// ---------------------------------------------------------------------------

/**
 * Query for GET /workspaces/:workspaceId/memberships/:membershipId/score
 *
 * @example
 * { from: "2026-05-01", to: "2026-06-08", page_size: 30 }
 */
export const ScoreHistoryQuerySchema = z.object({
  from:      z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Must be YYYY-MM-DD').optional(),
  to:        z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Must be YYYY-MM-DD').optional(),
  /** Opaque cursor — pass back the `nextCursor` value verbatim. */
  cursor:    z.string().optional(),
  page_size: z.coerce.number().int().min(1).max(100).default(30),
}).refine(
  (q) => !q.from || !q.to || q.from <= q.to,
  { message: '`from` must be on or before `to`', path: ['to'] },
);
export type ScoreHistoryQuery = z.infer<typeof ScoreHistoryQuerySchema>;

/**
 * Query for PUT /workspaces/:workspaceId/score-weights
 *
 * @example
 * { consistency_w: 0.30, depth_w: 0.20, message_quality_w: 0.20, review_participation_w: 0.15, spread_w: 0.15 }
 */
export const ScoreWeightsBodySchema = z.object({
  consistency_w:           z.number().gt(0).lte(1),
  depth_w:                 z.number().gt(0).lte(1),
  message_quality_w:       z.number().gt(0).lte(1),
  review_participation_w:  z.number().gt(0).lte(1),
  spread_w:                z.number().gt(0).lte(1),
}).refine(
  (b) => Math.abs(b.consistency_w + b.depth_w + b.message_quality_w + b.review_participation_w + b.spread_w - 1.0) <= 1e-6,
  { message: 'Score weights must sum to 1.0' },
);
export type ScoreWeightsBody = z.infer<typeof ScoreWeightsBodySchema>;

// ---------------------------------------------------------------------------
// Response schemas — discriminated union on `visibility`
// ---------------------------------------------------------------------------

/** Sub-score breakdown returned only when visibility = 'full'. */
const SubScoresSchema = z.object({
  consistency:          z.number().nullable(),
  depth:                z.number().nullable(),
  messageQuality:       z.number().nullable(),
  reviewParticipation:  z.number().nullable(),
  spread:               z.number().nullable(),
  weightsUsed:          z.record(z.string(), z.number()),
  messageQualityIsHeuristic: z.boolean(),
});

/**
 * Full score record — developer's own view, or manager view when individual
 * consent is granted.
 *
 * @example
 * {
 *   "visibility": "full",
 *   "date": "2026-06-08",
 *   "score": 72.4,
 *   "activeDaysInWindow": 9,
 *   "consistency": 68.0,
 *   "depth": 85.0,
 *   "messageQuality": 61.0,
 *   "reviewParticipation": 80.0,
 *   "spread": 70.0,
 *   "weightsUsed": { "consistency_w": 0.25, "depth_w": 0.20, "message_quality_w": 0.20, "review_participation_w": 0.20, "spread_w": 0.15 },
 *   "trend7d": 3.2,
 *   "trend30d": -1.5,
 *   "messageQualityIsHeuristic": false,
 *   "computedAt": "2026-06-08T00:03:42.000Z"
 * }
 */
export const FullScoreRecordSchema = z.object({
  visibility:          z.literal('full'),
  date:                z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  score:               z.number().nullable(),
  activeDaysInWindow:  z.number().int(),
  trend7d:             z.number().nullable(),
  trend30d:            z.number().nullable(),
  computedAt:          z.string().datetime(),
}).merge(SubScoresSchema);
export type FullScoreRecord = z.infer<typeof FullScoreRecordSchema>;

/**
 * Trend-only record — manager view without individual consent.
 *
 * @example
 * {
 *   "visibility": "trend_only",
 *   "date": "2026-06-08",
 *   "score": 72.4,
 *   "trend7d": 3.2,
 *   "trend30d": -1.5,
 *   "computedAt": "2026-06-08T00:03:42.000Z"
 * }
 */
export const TrendOnlyScoreRecordSchema = z.object({
  visibility:  z.literal('trend_only'),
  date:        z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  score:       z.number().nullable(),
  trend7d:     z.number().nullable(),
  trend30d:    z.number().nullable(),
  computedAt:  z.string().datetime(),
});
export type TrendOnlyScoreRecord = z.infer<typeof TrendOnlyScoreRecordSchema>;

export const ScoreRecordSchema = z.discriminatedUnion('visibility', [
  FullScoreRecordSchema,
  TrendOnlyScoreRecordSchema,
]);
export type ScoreRecord = z.infer<typeof ScoreRecordSchema>;

/**
 * Score history list response.
 *
 * @example
 * {
 *   "workspaceId": "ws-uuid",
 *   "membershipId": "mem-uuid",
 *   "visibility": "full",
 *   "items": [ { "...": "FullScoreRecord" } ],
 *   "nextCursor": "eyJkYXRlIjoiMjAyNi0wNS0yOCJ9"
 * }
 */
export const ScoreHistoryResponseSchema = z.object({
  workspaceId:  z.string().uuid(),
  membershipId: z.string().uuid(),
  visibility:   z.enum(['full', 'trend_only']),
  items:        z.array(ScoreRecordSchema),
  nextCursor:   z.string().nullable(),
});
export type ScoreHistoryResponse = z.infer<typeof ScoreHistoryResponseSchema>;

/**
 * Score weights response returned by GET and PUT.
 *
 * @example
 * {
 *   "workspaceId": "ws-uuid",
 *   "consistencyW": 0.25,
 *   "depthW": 0.20,
 *   "messageQualityW": 0.20,
 *   "reviewParticipationW": 0.20,
 *   "spreadW": 0.15,
 *   "updatedAt": "2026-06-08T00:00:00.000Z"
 * }
 */
export const ScoreWeightsResponseSchema = z.object({
  workspaceId:           z.string().uuid(),
  consistencyW:          z.number(),
  depthW:                z.number(),
  messageQualityW:       z.number(),
  reviewParticipationW:  z.number(),
  spreadW:               z.number(),
  updatedAt:             z.string().datetime(),
});
export type ScoreWeightsResponse = z.infer<typeof ScoreWeightsResponseSchema>;
