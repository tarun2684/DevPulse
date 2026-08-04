/**
 * Zod schemas for the Forecasting module (PRD §4.6, migration 0030).
 *
 * Reads expose the CURRENT forecast per subject — `forecasts` is a
 * current-value table (UPSERT on weekly recompute, not append-only history).
 * `inactivity` forecasts already carry a consent-resolved `subjectLabel`
 * ("a team member" or the developer's real name) baked into `result` at
 * compute time — no further redaction happens at read time.
 */

import { z } from 'zod';

// ---------------------------------------------------------------------------
// Enums
// ---------------------------------------------------------------------------

export const ForecastKindSchema       = z.enum(['pace', 'inactivity', 'pr_backlog']);
export const ConfidenceLevelSchema    = z.enum(['high', 'medium', 'low']);
export const ForecastSubjectTypeSchema = z.enum(['project', 'developer', 'team']);
export const PaceAssessmentSchema     = z.enum(['sustainable', 'declining', 'accelerating']);

// ---------------------------------------------------------------------------
// GET /workspaces/:wsId/forecasts — query
// ---------------------------------------------------------------------------

/**
 * @example all pace forecasts
 * GET /api/v1/workspaces/ws-uuid/forecasts?kind=pace
 *
 * @example forecasts for one project
 * GET /api/v1/workspaces/ws-uuid/forecasts?subject_type=project&subject_id=proj-uuid
 */
export const ListForecastsQuerySchema = z.object({
  kind:         ForecastKindSchema.optional(),
  subject_type: ForecastSubjectTypeSchema.optional(),
  subject_id:   z.string().uuid().optional(),
});

export type ListForecastsQuery = z.infer<typeof ListForecastsQuerySchema>;

// ---------------------------------------------------------------------------
// GET /workspaces/:wsId/forecasts — response
// ---------------------------------------------------------------------------

/**
 * @example pace forecast for a project
 * {
 *   "id": "a1b2c3d4-...",
 *   "kind": "pace",
 *   "subject_type": "project",
 *   "subject_id": "proj-uuid",
 *   "subject_name": "Billing Service",
 *   "result": {
 *     "paceAssessment": "declining",
 *     "summary": "Billing Service velocity is declining based on a linear trend over the last 8 week(s).",
 *     "subjectType": "project",
 *     "subjectId": "proj-uuid",
 *     "kind": "pace"
 *   },
 *   "confidence": "medium",
 *   "computed_at": "2026-06-08T03:00:00.000Z"
 * }
 *
 * @example inactivity forecast — no consent, anonymous label
 * {
 *   "id": "b2c3d4e5-...",
 *   "kind": "inactivity",
 *   "subject_type": "developer",
 *   "subject_id": "8f3e2a10-...",
 *   "subject_name": null,
 *   "result": {
 *     "kind": "inactivity",
 *     "subjectType": "developer",
 *     "subjectId": "8f3e2a10-...",
 *     "inactivity": { "hasInactivityRisk": true, "consecutiveDecliningWeeks": 2, "subjectLabel": "a team member" },
 *     "summary": "a team member's weekly commit activity has declined for 2 consecutive week(s).",
 *   },
 *   "confidence": "medium",
 *   "computed_at": "2026-06-08T03:00:00.000Z"
 * }
 *
 * @example inactivity forecast — consent granted, named
 * {
 *   "id": "c3d4e5f6-...",
 *   "kind": "inactivity",
 *   "subject_type": "developer",
 *   "subject_id": "8f3e2a10-...",
 *   "subject_name": "Priya Shah",
 *   "result": {
 *     "kind": "inactivity",
 *     "subjectType": "developer",
 *     "subjectId": "8f3e2a10-...",
 *     "inactivity": { "hasInactivityRisk": true, "consecutiveDecliningWeeks": 2, "subjectLabel": "Priya Shah" },
 *     "summary": "Priya Shah's weekly commit activity has declined for 2 consecutive week(s)."
 *   },
 *   "confidence": "medium",
 *   "computed_at": "2026-06-08T03:00:00.000Z"
 * }
 *
 * @example pr_backlog forecast for a project
 * {
 *   "id": "d4e5f6a7-...",
 *   "kind": "pr_backlog",
 *   "subject_type": "project",
 *   "subject_id": "proj-uuid",
 *   "subject_name": "Billing Service",
 *   "result": {
 *     "kind": "pr_backlog",
 *     "subjectType": "project",
 *     "subjectId": "proj-uuid",
 *     "prBacklog": { "hasGrowingBacklog": true, "consecutiveWeeks": 3 },
 *     "summary": "Billing Service has had more PRs opened than merged for 3 consecutive week(s)."
 *   },
 *   "confidence": "medium",
 *   "computed_at": "2026-06-08T03:00:00.000Z"
 * }
 */
export const ForecastResponseSchema = z.object({
  id:           z.string().uuid(),
  kind:         ForecastKindSchema,
  subject_type: ForecastSubjectTypeSchema,
  subject_id:   z.string().uuid(),
  /** Resolved display name for subject_type='project'. Null for 'developer' (consent-governed label lives in result.inactivity.subjectLabel) and 'team'. */
  subject_name: z.string().nullable(),
  result:       z.record(z.string(), z.unknown()),
  confidence:   ConfidenceLevelSchema,
  computed_at:  z.string().datetime(),
});

export type ForecastResponse = z.infer<typeof ForecastResponseSchema>;

/**
 * @example
 * {
 *   "items": [ ... ],
 *   "plan_eligible": true
 * }
 *
 * @example Starter/Free workspace — forecasting not available (PRD §12.1)
 * {
 *   "items": [],
 *   "plan_eligible": false
 * }
 */
export const ForecastListResponseSchema = z.object({
  items: z.array(ForecastResponseSchema),
  /** false for Starter/Free workspaces — forecasting is Growth-plan only; items is always empty in that case. */
  plan_eligible: z.boolean(),
});

export type ForecastListResponse = z.infer<typeof ForecastListResponseSchema>;
