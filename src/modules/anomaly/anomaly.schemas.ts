/**
 * Zod schemas for the Anomaly module (PRD §8.1-§8.5, migration 0045/0046).
 *
 * Reads project consent to a manager-safe shape: subject_type='developer'
 * rows where the viewer lacks consent are returned with subject_id/
 * subject_name redacted and is_aggregate_only=true (PRD §8.5 — "non-
 * consented developer appear anonymized in the response", anonymized not
 * omitted, unlike the Insight History endpoint's filter-out behavior).
 */

import { z } from 'zod';

// ---------------------------------------------------------------------------
// Enums
// ---------------------------------------------------------------------------

export const AnomalyTypeSchema = z.enum([
  'inactivity',
  'force_push',
  'large_diff',
  'outside_hours',
  'file_deletion_spike',
  'revert_commit',
  'pr_stale',
  'pr_complex',
  'pr_merged_without_review',
  'pr_closed_no_merge',
  'pr_merge_conflict_detected',
  'project_inactivity',
  'project_concentration_risk',
  'project_contributor_drop',
  // Module 15.3 — Team Health Bottleneck Detection
  'workflow_stuck_prs',
  'review_bottleneck',
  'critical_project_single_contributor',
]);

export const AnomalySeveritySchema    = z.enum(['info', 'warning', 'critical']);
export const AnomalySubjectTypeSchema = z.enum(['developer', 'project', 'workspace', 'pull_request']);

// ---------------------------------------------------------------------------
// GET /workspaces/:wsId/anomalies — query
// ---------------------------------------------------------------------------

/**
 * @example all open warning+critical anomalies in the last 7 days
 * GET /api/v1/workspaces/ws-uuid/anomalies?severity=warning&from=2026-06-12T00:00:00.000Z&to=2026-06-19T00:00:00.000Z&acknowledged=false
 *
 * @example all force_push anomalies for one developer
 * GET /api/v1/workspaces/ws-uuid/anomalies?type=force_push&subject_type=developer&subject_id=8f3e2a10-...
 */
export const ListAnomaliesQuerySchema = z.object({
  severity:     AnomalySeveritySchema.optional(),
  type:         AnomalyTypeSchema.optional(),
  subject_type: AnomalySubjectTypeSchema.optional(),
  subject_id:   z.string().uuid().optional(),
  acknowledged: z.coerce.boolean().optional(),
  from:         z.string().datetime().optional(),
  to:           z.string().datetime().optional(),
  cursor:       z.string().uuid().optional(),
  page_size:    z.coerce.number().int().min(1).max(100).default(20),
});

export type ListAnomaliesQuery = z.infer<typeof ListAnomaliesQuerySchema>;

// ---------------------------------------------------------------------------
// GET /memberships/:membershipId/anomalies — self-view (PRD §8.1/§9, Module 9 personal view)
// ---------------------------------------------------------------------------

/**
 * A developer's own anomaly list never needs consent gating or anonymizing
 * — it is always their own data, viewed by themselves (Rules §4.2.1: "a
 * developer can ONLY see their own data" is the access boundary, not a
 * consent decision). No subject_type/subject_id filters — the endpoint is
 * always scoped to the caller's own membership.
 *
 * @example
 * GET /api/v1/memberships/8f3e2a10-.../anomalies?severity=warning&page_size=20
 */
export const ListMyAnomaliesQuerySchema = z.object({
  severity:     AnomalySeveritySchema.optional(),
  type:         AnomalyTypeSchema.optional(),
  acknowledged: z.coerce.boolean().optional(),
  from:         z.string().datetime().optional(),
  to:           z.string().datetime().optional(),
  cursor:       z.string().uuid().optional(),
  page_size:    z.coerce.number().int().min(1).max(100).default(20),
});

export type ListMyAnomaliesQuery = z.infer<typeof ListMyAnomaliesQuerySchema>;

/**
 * @example
 * {
 *   "id": "a1b2c3d4-...",
 *   "type": "inactivity",
 *   "severity": "warning",
 *   "detail": { "consecutive_days": 2, "last_active_date": "2026-06-17" },
 *   "acknowledged": false,
 *   "detected_at": "2026-06-19T18:30:00.000Z",
 *   "created_at": "2026-06-19T18:30:01.000Z"
 * }
 */
export const MyAnomalyResponseSchema = z.object({
  id:           z.string().uuid(),
  type:         AnomalyTypeSchema,
  severity:     AnomalySeveritySchema,
  detail:       z.record(z.string(), z.unknown()),
  acknowledged: z.boolean(),
  detected_at:  z.string().datetime(),
  created_at:   z.string().datetime(),
});

export type MyAnomalyResponse = z.infer<typeof MyAnomalyResponseSchema>;

/**
 * @example
 * { "items": [ ... ], "next_cursor": null }
 */
export const MyAnomalyListResponseSchema = z.object({
  items:       z.array(MyAnomalyResponseSchema),
  next_cursor: z.string().uuid().nullable(),
});

export type MyAnomalyListResponse = z.infer<typeof MyAnomalyListResponseSchema>;

// ---------------------------------------------------------------------------
// GET /workspaces/:wsId/anomalies — response
// ---------------------------------------------------------------------------

/**
 * @example named developer anomaly (consent granted)
 * {
 *   "id": "a1b2c3d4-...",
 *   "type": "force_push",
 *   "severity": "critical",
 *   "subject_type": "developer",
 *   "subject_id": "8f3e2a10-...",
 *   "subject_name": "Priya Shah",
 *   "is_aggregate_only": false,
 *   "detail": { "branch": "main", "commit_sha": "a1b2c3d" },
 *   "acknowledged": false,
 *   "acknowledged_by_user_id": null,
 *   "acknowledged_at": null,
 *   "detected_at": "2026-06-19T08:12:00.000Z",
 *   "created_at": "2026-06-19T08:12:01.000Z"
 * }
 *
 * @example non-consented developer — anonymized, NOT omitted (PRD §8.5)
 * {
 *   "id": "b2c3d4e5-...",
 *   "type": "inactivity",
 *   "severity": "warning",
 *   "subject_type": "developer",
 *   "subject_id": null,
 *   "subject_name": null,
 *   "is_aggregate_only": true,
 *   "detail": { "inactive_working_days": 2 },
 *   "acknowledged": false,
 *   "acknowledged_by_user_id": null,
 *   "acknowledged_at": null,
 *   "detected_at": "2026-06-19T06:00:00.000Z",
 *   "created_at": "2026-06-19T06:00:01.000Z"
 * }
 */
export const AnomalyResponseSchema = z.object({
  id:                      z.string().uuid(),
  type:                    AnomalyTypeSchema,
  severity:                AnomalySeveritySchema,
  subject_type:            AnomalySubjectTypeSchema,
  /** Null for non-consented developer-subject rows (Rules §4.3 — never leak subject_id when aggregate_only). */
  subject_id:              z.string().uuid().nullable(),
  /** Null for non-consented developer-subject rows; always populated for project/workspace subjects. */
  subject_name:            z.string().nullable(),
  is_aggregate_only:       z.boolean(),
  detail:                  z.record(z.string(), z.unknown()),
  acknowledged:            z.boolean(),
  acknowledged_by_user_id: z.string().uuid().nullable(),
  acknowledged_at:         z.string().datetime().nullable(),
  detected_at:             z.string().datetime(),
  created_at:              z.string().datetime(),
});

export type AnomalyResponse = z.infer<typeof AnomalyResponseSchema>;

/**
 * @example
 * { "items": [ ... ], "next_cursor": "b2c3d4e5-..." }
 */
export const AnomalyListResponseSchema = z.object({
  items:       z.array(AnomalyResponseSchema),
  next_cursor: z.string().uuid().nullable(),
});

export type AnomalyListResponse = z.infer<typeof AnomalyListResponseSchema>;

// ---------------------------------------------------------------------------
// POST /workspaces/:wsId/anomalies/:id/acknowledge — response
// ---------------------------------------------------------------------------

/**
 * @example
 * {
 *   "id": "a1b2c3d4-...",
 *   "acknowledged": true,
 *   "acknowledged_by_user_id": "5f6a7b8c-...",
 *   "acknowledged_at": "2026-06-19T09:00:00.000Z"
 * }
 */
export const AcknowledgeAnomalyResponseSchema = z.object({
  id:                      z.string().uuid(),
  acknowledged:            z.literal(true),
  acknowledged_by_user_id: z.string().uuid(),
  acknowledged_at:         z.string().datetime(),
});

export type AcknowledgeAnomalyResponse = z.infer<typeof AcknowledgeAnomalyResponseSchema>;

// ---------------------------------------------------------------------------
// GET /workspaces/:wsId/anomaly-rules — response
// ---------------------------------------------------------------------------

/**
 * @example
 * {
 *   "inactivity_days": 2,
 *   "pr_stale_hours": 72,
 *   "large_diff_multiplier": 10.0,
 *   "immediate_alert_types": ["force_push", "pr_merged_without_review"],
 *   "updated_at": "2026-06-01T00:00:00.000Z"
 * }
 */
export const AnomalyRulesResponseSchema = z.object({
  inactivity_days:        z.number().int().min(1).max(7),
  pr_stale_hours:         z.number().int().min(24).max(168),
  large_diff_multiplier:  z.number().min(3.0).max(50.0),
  immediate_alert_types:  z.array(AnomalyTypeSchema),
  updated_at:             z.string().datetime(),
});

export type AnomalyRulesResponse = z.infer<typeof AnomalyRulesResponseSchema>;

// ---------------------------------------------------------------------------
// PATCH /workspaces/:wsId/anomaly-rules — request
// ---------------------------------------------------------------------------

/**
 * @example promote large_diff to immediate routing and tighten the stale threshold
 * {
 *   "pr_stale_hours": 48,
 *   "immediate_alert_types": ["force_push", "pr_merged_without_review", "large_diff"]
 * }
 *
 * @example loosen inactivity detection to 4 days
 * { "inactivity_days": 4 }
 */
export const UpdateAnomalyRulesBodySchema = z.object({
  inactivity_days:        z.number().int().min(1).max(7).optional(),
  pr_stale_hours:         z.number().int().min(24).max(168).optional(),
  large_diff_multiplier:  z.number().min(3.0).max(50.0).optional(),
  immediate_alert_types:  z.array(AnomalyTypeSchema).max(AnomalyTypeSchema.options.length).optional(),
}).refine((body) => Object.keys(body).length > 0, { message: 'At least one field must be provided.' });

export type UpdateAnomalyRulesBody = z.infer<typeof UpdateAnomalyRulesBodySchema>;
