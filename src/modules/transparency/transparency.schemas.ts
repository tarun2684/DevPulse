/**
 * transparency.schemas.ts — Module 9.3 Transparency Mode (PRD §9.3).
 *
 * Transparency mode is the developer's unfiltered window into every signal
 * DevPulse has computed about them.  Access is developer-self only and
 * independent of consent state — the developer is NEVER in the dark about
 * data held about them.
 *
 * Growth plan only.
 *
 * Rules §8.3.1 — Zod at every controller boundary.
 * Rules §8.1.5 — responses projected through Zod before returning.
 */

import { z } from 'zod';

// ---------------------------------------------------------------------------
// Enums (closed sets)
// ---------------------------------------------------------------------------

export const DeveloperItemStatusSchema = z.enum(['acknowledged', 'dismissed', 'unacknowledged']);
export type DeveloperItemStatus = z.infer<typeof DeveloperItemStatusSchema>;

export const InsightTypeSchema = z.enum(['recognition', 'flag', 'suggestion', 'anomaly']);
export type InsightType = z.infer<typeof InsightTypeSchema>;

export const SeveritySchema = z.enum(['info', 'warning', 'critical']);
export type Severity = z.infer<typeof SeveritySchema>;

export const ConfidenceSchema = z.enum(['high', 'medium', 'low']);
export type Confidence = z.infer<typeof ConfidenceSchema>;

// ---------------------------------------------------------------------------
// Commit Context Score breakdown
// ---------------------------------------------------------------------------

/**
 * A single sub-score entry in the CCS breakdown.
 * The developer can see the exact weight used and the underlying data
 * points that produced the score.
 *
 * @example
 * {
 *   "name": "consistency",
 *   "weight": 0.25,
 *   "sub_score": 74.5,
 *   "weighted_contribution": 18.6,
 *   "underlying_data": {
 *     "active_days_in_window": 9,
 *     "window_days": 14,
 *     "description": "9 active coding days out of the last 14 calendar days."
 *   }
 * }
 */
export const CcsSubScoreSchema = z.object({
  name:                    z.enum(['consistency', 'depth', 'message_quality', 'review_participation', 'spread']),
  weight:                  z.number().min(0).max(1),
  sub_score:               z.number().min(0).max(100),
  weighted_contribution:   z.number().min(0).max(100),
  /** Human-readable explanation of what data drove the sub-score. */
  underlying_data:         z.record(z.string(), z.unknown()),
});
export type CcsSubScore = z.infer<typeof CcsSubScoreSchema>;

/**
 * Full Commit Context Score breakdown for transparency.
 *
 * @example
 * {
 *   "score_date": "2026-07-03",
 *   "score": 71.2,
 *   "trend_7d": 3.1,
 *   "trend_30d": -1.4,
 *   "sub_scores": [...],
 *   "computed_at": "2026-07-03T06:00:00Z"
 * }
 */
export const CcsBreakdownSchema = z.object({
  score_date:   z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  score:        z.number().min(0).max(100),
  trend_7d:     z.number().nullable(),
  trend_30d:    z.number().nullable(),
  sub_scores:   z.array(CcsSubScoreSchema),
  computed_at:  z.string().datetime(),
}).nullable();
export type CcsBreakdown = z.infer<typeof CcsBreakdownSchema>;

// ---------------------------------------------------------------------------
// Flag note
// ---------------------------------------------------------------------------

/**
 * A developer-authored contextual note on an insight or anomaly.
 *
 * @example
 * {
 *   "id": "uuid",
 *   "insightId": "uuid",
 *   "anomalyId": null,
 *   "body": "This happened because we had a major refactoring sprint.",
 *   "sharedWithManager": true,
 *   "createdAt": "2026-07-03T09:00:00Z",
 *   "updatedAt": "2026-07-03T09:00:00Z"
 * }
 */
export const FlagNoteSchema = z.object({
  id:                 z.string().uuid(),
  insightId:          z.string().uuid().nullable(),
  anomalyId:          z.string().uuid().nullable(),
  body:               z.string().min(1).max(2000),
  sharedWithManager:  z.boolean(),
  createdAt:          z.string().datetime(),
  updatedAt:          z.string().datetime(),
});
export type FlagNote = z.infer<typeof FlagNoteSchema>;

// ---------------------------------------------------------------------------
// Flags about me — insights and anomalies
// ---------------------------------------------------------------------------

/**
 * A developer insight (Module 4.3) as it appears in transparency mode.
 * source_data_ref is expanded to human-readable references.
 *
 * @example
 * {
 *   "id": "uuid",
 *   "type": "flag",
 *   "severity": "info",
 *   "body": "You submitted 0 PR reviews this week despite authoring 3 PRs.",
 *   "confidence": "high",
 *   "sourceDataExpanded": {
 *     "prs_authored": 3,
 *     "prs_reviewed": 0,
 *     "period": "2026-06-23 – 2026-06-29",
 *     "description": "Review participation below threshold for the week."
 *   },
 *   "detectedAt": "2026-06-30T06:00:00Z",
 *   "currentStatus": "unacknowledged",
 *   "developerNote": null
 * }
 */
export const InsightFlagSchema = z.object({
  id:                  z.string().uuid(),
  type:                InsightTypeSchema,
  severity:            SeveritySchema,
  body:                z.string(),
  confidence:          ConfidenceSchema,
  /** source_data_ref expanded to human-readable key/value pairs. */
  sourceDataExpanded:  z.record(z.string(), z.unknown()),
  detectedAt:          z.string().datetime(),
  currentStatus:       DeveloperItemStatusSchema,
  developerNote:       FlagNoteSchema.nullable(),
});
export type InsightFlag = z.infer<typeof InsightFlagSchema>;

/**
 * An anomaly (Module 8) as it appears in transparency mode.
 *
 * @example
 * {
 *   "id": "uuid",
 *   "type": "inactivity",
 *   "severity": "warning",
 *   "detailExpanded": {
 *     "consecutive_inactive_days": 3,
 *     "from_date": "2026-07-01",
 *     "to_date": "2026-07-03",
 *     "description": "No commit or review activity for 3 consecutive working days."
 *   },
 *   "detectedAt": "2026-07-03T08:00:00Z",
 *   "currentStatus": "acknowledged",
 *   "developerNote": {
 *     "id": "uuid",
 *     "body": "I was on sick leave, formal entry added.",
 *     "sharedWithManager": true,
 *     ...
 *   }
 * }
 */
export const AnomalyFlagSchema = z.object({
  id:              z.string().uuid(),
  type:            z.string(),
  severity:        SeveritySchema,
  /** anomaly.detail JSONB expanded to human-readable references. */
  detailExpanded:  z.record(z.string(), z.unknown()),
  detectedAt:      z.string().datetime(),
  currentStatus:   DeveloperItemStatusSchema,
  developerNote:   FlagNoteSchema.nullable(),
});
export type AnomalyFlag = z.infer<typeof AnomalyFlagSchema>;

// ---------------------------------------------------------------------------
// Transparency response
// ---------------------------------------------------------------------------

/**
 * Full response for GET /me/transparency.
 *
 * @example
 * {
 *   "commitContextScoreBreakdown": {
 *     "score_date": "2026-07-03",
 *     "score": 71.2,
 *     ...
 *   },
 *   "flagsAboutMe": {
 *     "insights": [...],
 *     "anomalies": [...]
 *   }
 * }
 */
export const TransparencyResponseSchema = z.object({
  /** null when no CCS row has been computed yet (< 3 active days of data). */
  commitContextScoreBreakdown: CcsBreakdownSchema,
  flagsAboutMe: z.object({
    insights:  z.array(InsightFlagSchema),
    anomalies: z.array(AnomalyFlagSchema),
  }),
});
export type TransparencyResponse = z.infer<typeof TransparencyResponseSchema>;

// ---------------------------------------------------------------------------
// Request schemas
// ---------------------------------------------------------------------------

/**
 * POST /me/transparency/notes
 * Exactly one of insight_id / anomaly_id must be supplied.
 *
 * @example
 * { "insightId": "uuid", "body": "Context: refactoring sprint that week." }
 *
 * @example
 * { "anomalyId": "uuid", "body": "I was attending offsite, not inactive." }
 */
export const CreateFlagNoteBodySchema = z
  .object({
    insightId: z.string().uuid().optional(),
    anomalyId: z.string().uuid().optional(),
    body:      z.string().min(1).max(2000),
  })
  .refine(
    (d) => Boolean(d.insightId) !== Boolean(d.anomalyId),
    { message: 'Exactly one of insightId or anomalyId must be provided.' },
  );
export type CreateFlagNoteBody = z.infer<typeof CreateFlagNoteBodySchema>;

/**
 * PATCH /me/transparency/notes/:noteId
 * At least one field must be present.
 *
 * @example
 * { "body": "Updated context." }
 *
 * @example
 * { "sharedWithManager": true }
 */
export const UpdateFlagNoteBodySchema = z
  .object({
    body:               z.string().min(1).max(2000).optional(),
    sharedWithManager:  z.boolean().optional(),
  })
  .refine(
    (d) => d.body !== undefined || d.sharedWithManager !== undefined,
    { message: 'At least one of body or sharedWithManager must be provided.' },
  );
export type UpdateFlagNoteBody = z.infer<typeof UpdateFlagNoteBodySchema>;

/**
 * Query params for GET /me/transparency (optional pagination on flags).
 */
export const TransparencyQuerySchema = z.object({
  insightLimit:  z.coerce.number().int().min(1).max(100).default(50),
  insightOffset: z.coerce.number().int().min(0).default(0),
  anomalyLimit:  z.coerce.number().int().min(1).max(100).default(50),
  anomalyOffset: z.coerce.number().int().min(0).default(0),
});
export type TransparencyQuery = z.infer<typeof TransparencyQuerySchema>;
