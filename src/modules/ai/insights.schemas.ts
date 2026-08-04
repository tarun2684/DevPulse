/**
 * Zod schemas for the Insights module (PRD §4.2-§4.9, migration 0025).
 *
 * Reads project consent to a manager-safe shape: subject_type='developer'
 * rows with is_aggregate_only=true are folded by the controller into an
 * anonymous team-level entry BEFORE serialization — these schemas describe
 * the wire shape AFTER that projection (subject_id/subject_name absent for
 * aggregate-only rows).
 */

import { z } from 'zod';

// ---------------------------------------------------------------------------
// Enums
// ---------------------------------------------------------------------------

export const InsightTypeSchema     = z.enum(['recognition', 'flag', 'suggestion', 'anomaly', 'workload_balance']);
export const InsightSeveritySchema = z.enum(['info', 'warning', 'critical']);
export const ConfidenceLevelSchema = z.enum(['high', 'medium', 'low']);
export const InsightSubjectTypeSchema = z.enum(['developer', 'project', 'team']);

// ---------------------------------------------------------------------------
// GET /workspaces/:wsId/insights — query
// ---------------------------------------------------------------------------

/**
 * @example list all warning+critical flags from the last 7 days
 * GET /api/v1/workspaces/ws-uuid/insights?type=flag&severity=warning&from=2026-06-06&to=2026-06-12
 *
 * @example all insights for one project
 * GET /api/v1/workspaces/ws-uuid/insights?subject_type=project&subject_id=proj-uuid
 */
export const ListInsightsQuerySchema = z.object({
  type:        InsightTypeSchema.optional(),
  severity:    InsightSeveritySchema.optional(),
  subject_type: InsightSubjectTypeSchema.optional(),
  subject_id:  z.string().uuid().optional(),
  from:        z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'from must be YYYY-MM-DD').optional(),
  to:          z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'to must be YYYY-MM-DD').optional(),
  cursor:      z.string().uuid().optional(),
  page_size:   z.coerce.number().int().min(1).max(100).default(20),
});

export type ListInsightsQuery = z.infer<typeof ListInsightsQuerySchema>;

// ---------------------------------------------------------------------------
// GET /workspaces/:wsId/insights — response
// ---------------------------------------------------------------------------

/**
 * @example named developer insight (consent granted)
 * {
 *   "id": "a1b2c3d4-...",
 *   "subject_type": "developer",
 *   "subject_id": "8f3e2a10-...",
 *   "subject_name": "Priya Shah",
 *   "period_date": "2026-06-12",
 *   "type": "recognition",
 *   "severity": "info",
 *   "body": "You kept a consistent commit rhythm this week, with active days on 5 of the last 7.",
 *   "confidence": "high",
 *   "source_data_ref": { "metricKey": "dev_daily_aggregates", "periodStart": "2026-05-30", "periodEnd": "2026-06-12", "value": { "activeDays": 9 } },
 *   "prompt_key": "developer_insight",
 *   "prompt_version": 1,
 *   "manager_feedback": null,
 *   "created_at": "2026-06-12T06:05:00.000Z"
 * }
 *
 * @example non-consented developer — folded to anonymous team signal
 * {
 *   "id": "b2c3d4e5-...",
 *   "subject_type": "team",
 *   "subject_id": "ws-uuid",
 *   "subject_name": null,
 *   "period_date": "2026-06-12",
 *   "type": "flag",
 *   "severity": "warning",
 *   "body": "One developer's activity dropped sharply compared to their recent baseline.",
 *   "confidence": "medium",
 *   "source_data_ref": { "metricKey": "dev_daily_aggregates", "periodStart": "2026-05-30", "periodEnd": "2026-06-12", "value": { "activeDays": 1 } },
 *   "prompt_key": "developer_insight",
 *   "prompt_version": 1,
 *   "manager_feedback": null,
 *   "created_at": "2026-06-12T06:05:00.000Z"
 * }
 */
export const InsightResponseSchema = z.object({
  id:               z.string().uuid(),
  subject_type:     InsightSubjectTypeSchema,
  subject_id:       z.string().uuid(),
  /** Present only for subject_type='project'/'team', or 'developer' rows with consent. Null for anonymous-folded rows. */
  subject_name:     z.string().nullable(),
  period_date:      z.string(),
  type:             InsightTypeSchema,
  severity:         InsightSeveritySchema,
  body:             z.string(),
  confidence:       ConfidenceLevelSchema,
  source_data_ref:  z.record(z.string(), z.unknown()),
  prompt_key:       z.string(),
  prompt_version:   z.number().int(),
  manager_feedback: z.enum(['accurate', 'inaccurate']).nullable(),
  created_at:       z.string().datetime(),
});

export type InsightResponse = z.infer<typeof InsightResponseSchema>;

/**
 * @example
 * {
 *   "items": [ ... ],
 *   "next_cursor": "b2c3d4e5-..."
 * }
 */
export const InsightListResponseSchema = z.object({
  items:       z.array(InsightResponseSchema),
  next_cursor: z.string().uuid().nullable(),
});

export type InsightListResponse = z.infer<typeof InsightListResponseSchema>;

// ---------------------------------------------------------------------------
// GET /workspaces/:wsId/insights/summary — query + response
// ---------------------------------------------------------------------------

/**
 * @example
 * GET /api/v1/workspaces/ws-uuid/insights/summary?from=2026-06-06&to=2026-06-12
 */
export const InsightsSummaryQuerySchema = z.object({
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'from must be YYYY-MM-DD'),
  to:   z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'to must be YYYY-MM-DD'),
});

export type InsightsSummaryQuery = z.infer<typeof InsightsSummaryQuerySchema>;

/**
 * @example
 * {
 *   "from": "2026-06-06",
 *   "to": "2026-06-12",
 *   "counts": { "recognition": 4, "flag": 2, "suggestion": 1, "anomaly": 0 }
 * }
 */
export const InsightsSummaryResponseSchema = z.object({
  from:   z.string(),
  to:     z.string(),
  counts: z.object({
    recognition: z.number().int().nonnegative(),
    flag:        z.number().int().nonnegative(),
    suggestion:  z.number().int().nonnegative(),
    anomaly:     z.number().int().nonnegative(),
  }),
});

export type InsightsSummaryResponse = z.infer<typeof InsightsSummaryResponseSchema>;

// ---------------------------------------------------------------------------
// POST /workspaces/:wsId/insights/:insightId/feedback — request/response
// ---------------------------------------------------------------------------

/**
 * @example mark an insight as inaccurate
 * { "feedback": "inaccurate" }
 *
 * @example confirm an insight is accurate
 * { "feedback": "accurate" }
 */
export const InsightFeedbackBodySchema = z.object({
  feedback: z.enum(['accurate', 'inaccurate']),
});

export type InsightFeedbackBody = z.infer<typeof InsightFeedbackBodySchema>;

/**
 * @example
 * {
 *   "id": "a1b2c3d4-...",
 *   "manager_feedback": "inaccurate",
 *   "feedback_at": "2026-06-12T10:00:00.000Z"
 * }
 */
export const InsightFeedbackResponseSchema = z.object({
  id:               z.string().uuid(),
  manager_feedback: z.enum(['accurate', 'inaccurate']),
  feedback_at:      z.string().datetime(),
});

export type InsightFeedbackResponse = z.infer<typeof InsightFeedbackResponseSchema>;

// ---------------------------------------------------------------------------
// POST /workspaces/:wsId/insights/:insightId/share — request/response (PRD §4.8)
// ---------------------------------------------------------------------------

/**
 * Manager edit-before-share (PRD §4.8). Only insights with
 * subject_type='developer' and is_aggregate_only=false may be shared — the
 * server rejects shares of anonymous/aggregate-only insights with
 * CONSENT_NOT_GRANTED (Rules §4.2.1/§4.3).
 *
 * @example share the AI-drafted body unchanged
 * { "edited_body": "You kept a consistent commit rhythm this week, with active days on 5 of the last 7." }
 *
 * @example share a manager-edited version
 * { "edited_body": "Nice consistency this week — keep it up! Let me know if you want to pair on the auth refactor next." }
 */
export const ShareInsightBodySchema = z.object({
  edited_body: z.string().min(1).max(2000),
});

export type ShareInsightBody = z.infer<typeof ShareInsightBodySchema>;

/**
 * @example
 * {
 *   "id": "c3d4e5f6-...",
 *   "insight_id": "a1b2c3d4-...",
 *   "shared_with_membership_id": "8f3e2a10-...",
 *   "original_body": "You kept a consistent commit rhythm this week, with active days on 5 of the last 7.",
 *   "edited_body": "Nice consistency this week — keep it up! Let me know if you want to pair on the auth refactor next.",
 *   "created_at": "2026-06-12T10:05:00.000Z"
 * }
 */
export const InsightShareResponseSchema = z.object({
  id:                        z.string().uuid(),
  insight_id:                z.string().uuid(),
  shared_with_membership_id: z.string().uuid(),
  original_body:             z.string(),
  edited_body:               z.string(),
  created_at:                z.string().datetime(),
});

export type InsightShareResponse = z.infer<typeof InsightShareResponseSchema>;

// ---------------------------------------------------------------------------
// GET /workspaces/:wsId/insights/shared-with-me — query + response (PRD §4.8/§9)
// ---------------------------------------------------------------------------

/**
 * @example
 * GET /api/v1/workspaces/ws-uuid/insights/shared-with-me?page_size=20
 */
export const SharedWithMeQuerySchema = z.object({
  cursor:    z.string().uuid().optional(),
  page_size: z.coerce.number().int().min(1).max(100).default(20),
});

export type SharedWithMeQuery = z.infer<typeof SharedWithMeQuerySchema>;

/**
 * @example
 * {
 *   "items": [
 *     {
 *       "id": "c3d4e5f6-...",
 *       "insight_id": "a1b2c3d4-...",
 *       "edited_body": "Nice consistency this week — keep it up!",
 *       "created_at": "2026-06-12T10:05:00.000Z"
 *     }
 *   ],
 *   "next_cursor": null
 * }
 */
export const SharedWithMeResponseSchema = z.object({
  items: z.array(z.object({
    id:          z.string().uuid(),
    insight_id:  z.string().uuid(),
    edited_body: z.string(),
    created_at:  z.string().datetime(),
  })),
  next_cursor: z.string().uuid().nullable(),
});

export type SharedWithMeResponse = z.infer<typeof SharedWithMeResponseSchema>;

// ---------------------------------------------------------------------------
// GET /workspaces/:wsId/insights/prompt-analytics — response (PRD §4.8)
// ---------------------------------------------------------------------------

/**
 * @example
 * {
 *   "items": [
 *     {
 *       "prompt_key": "developer_insight",
 *       "prompt_version": 2,
 *       "total_insights": 18,
 *       "feedback_count": 6,
 *       "accurate_count": 5,
 *       "inaccurate_count": 1,
 *       "accuracy_rate": 0.8333
 *     },
 *     {
 *       "prompt_key": "developer_insight",
 *       "prompt_version": 1,
 *       "total_insights": 42,
 *       "feedback_count": 10,
 *       "accurate_count": 7,
 *       "inaccurate_count": 3,
 *       "accuracy_rate": 0.7
 *     }
 *   ]
 * }
 */
export const PromptVersionAccuracyResponseSchema = z.object({
  items: z.array(z.object({
    prompt_key:       z.string(),
    prompt_version:   z.number().int(),
    total_insights:   z.number().int().nonnegative(),
    feedback_count:   z.number().int().nonnegative(),
    accurate_count:   z.number().int().nonnegative(),
    inaccurate_count: z.number().int().nonnegative(),
    /** null when feedback_count = 0 (no feedback recorded yet for this prompt version). */
    accuracy_rate:    z.number().min(0).max(1).nullable(),
  })),
});

export type PromptVersionAccuracyResponse = z.infer<typeof PromptVersionAccuracyResponseSchema>;

// ---------------------------------------------------------------------------
// GET /workspaces/:wsId/insights/history — query (PRD §4.9, migration 0031)
// ---------------------------------------------------------------------------

/**
 * Opaque pagination cursor for Insight History — base64url-encoded JSON
 * `{"createdAt":"<ISO timestamp>","id":"<uuid>"}`, matching the
 * `(created_at DESC, id DESC)` ordering supported by
 * insights_workspace_subject_created_idx (migration 0031). Clients must
 * treat this as opaque and pass back `next_cursor` verbatim.
 */
export const InsightHistoryCursorSchema = z.string().min(1);

/**
 * @example all warning+critical flags from the last 7 days
 * GET /api/v1/workspaces/ws-uuid/insights/history?type=flag&severity=warning&from=2026-06-06&to=2026-06-12
 *
 * @example all insights about one developer
 * GET /api/v1/workspaces/ws-uuid/insights/history?subject_type=developer&subject_id=8f3e2a10-...
 *
 * @example page 2
 * GET /api/v1/workspaces/ws-uuid/insights/history?cursor=eyJjcmVhdGVkQXQiOiIyMDI2LTA2LTEyVDA2OjA1OjAwLjAwMFoiLCJpZCI6ImExYjJjM2Q0LS4uLiJ9
 */
export const ListInsightHistoryQuerySchema = z.object({
  type:         InsightTypeSchema.optional(),
  severity:     InsightSeveritySchema.optional(),
  subject_type: InsightSubjectTypeSchema.optional(),
  subject_id:   z.string().uuid().optional(),
  from:         z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'from must be YYYY-MM-DD').optional(),
  to:           z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'to must be YYYY-MM-DD').optional(),
  cursor:       InsightHistoryCursorSchema.optional(),
  page_size:    z.coerce.number().int().min(1).max(100).default(20),
});

export type ListInsightHistoryQuery = z.infer<typeof ListInsightHistoryQuerySchema>;

// ---------------------------------------------------------------------------
// GET /workspaces/:wsId/insights/history — response
// ---------------------------------------------------------------------------

/**
 * Insight History list item. Unlike {@link InsightResponseSchema} (which
 * folds non-consented developer rows to subject_type='team'), history rows
 * are either real consented/self-view developer rows or non-developer rows —
 * non-consented developer rows for other viewers are filtered out before
 * reaching this shape entirely (PRD §4.9).
 *
 * @example developer insight — consented, viewed by a manager
 * {
 *   "id": "a1b2c3d4-...",
 *   "subject_type": "developer",
 *   "subject_id": "8f3e2a10-...",
 *   "subject_name": "Priya Shah",
 *   "period_date": "2026-06-12",
 *   "type": "recognition",
 *   "severity": "info",
 *   "body": "You kept a consistent commit rhythm this week, with active days on 5 of the last 7.",
 *   "confidence": "high",
 *   "source_data_ref": { "metricKey": "dev_daily_aggregates", "periodStart": "2026-05-30", "periodEnd": "2026-06-12", "value": { "activeDays": 9 } },
 *   "prompt_key": "developer_insight",
 *   "prompt_version": 1,
 *   "manager_feedback": null,
 *   "created_at": "2026-06-12T06:05:00.000Z"
 * }
 *
 * @example developer insight — non-consented, viewed by the developer themself (self-view exception)
 * {
 *   "id": "b2c3d4e5-...",
 *   "subject_type": "developer",
 *   "subject_id": "8f3e2a10-...",
 *   "subject_name": "Priya Shah",
 *   "period_date": "2026-06-12",
 *   "type": "flag",
 *   "severity": "warning",
 *   "body": "Your activity dropped sharply compared to your recent baseline.",
 *   "confidence": "medium",
 *   "source_data_ref": { "metricKey": "dev_daily_aggregates", "periodStart": "2026-05-30", "periodEnd": "2026-06-12", "value": { "activeDays": 1 } },
 *   "prompt_key": "developer_insight",
 *   "prompt_version": 1,
 *   "manager_feedback": null,
 *   "created_at": "2026-06-12T06:05:00.000Z"
 * }
 *
 * @example project insight
 * {
 *   "id": "c3d4e5f6-...",
 *   "subject_type": "project",
 *   "subject_id": "proj-uuid",
 *   "subject_name": "Billing Service",
 *   "period_date": "2026-06-12",
 *   "type": "suggestion",
 *   "severity": "info",
 *   "body": "Commit activity for Billing Service increased by 35% compared to the prior week.",
 *   "confidence": "medium",
 *   "source_data_ref": { "metricKey": "velocity", "periodStart": "2026-06-01", "periodEnd": "2026-06-12", "value": { "deltaPct": 35 } },
 *   "prompt_key": "project_insight",
 *   "prompt_version": 1,
 *   "manager_feedback": null,
 *   "created_at": "2026-06-12T06:05:00.000Z"
 * }
 */
export const InsightHistoryItemSchema = z.object({
  id:               z.string().uuid(),
  subject_type:     InsightSubjectTypeSchema,
  subject_id:       z.string().uuid(),
  /** Resolved display name. Always populated for project/team and for developer rows reaching this endpoint (consented or self-view). */
  subject_name:     z.string().nullable(),
  period_date:      z.string(),
  type:             InsightTypeSchema,
  severity:         InsightSeveritySchema,
  body:             z.string(),
  confidence:       ConfidenceLevelSchema,
  source_data_ref:  z.record(z.string(), z.unknown()),
  prompt_key:       z.string(),
  prompt_version:   z.number().int(),
  manager_feedback: z.enum(['accurate', 'inaccurate']).nullable(),
  created_at:       z.string().datetime(),
});

export type InsightHistoryItem = z.infer<typeof InsightHistoryItemSchema>;

/**
 * @example
 * {
 *   "items": [ ... ],
 *   "next_cursor": "eyJjcmVhdGVkQXQiOiIyMDI2LTA2LTEyVDA2OjA1OjAwLjAwMFoiLCJpZCI6ImExYjJjM2Q0LS4uLiJ9"
 * }
 *
 * @example last page
 * {
 *   "items": [ ... ],
 *   "next_cursor": null
 * }
 */
export const InsightHistoryListResponseSchema = z.object({
  items:       z.array(InsightHistoryItemSchema),
  next_cursor: z.string().nullable(),
});

export type InsightHistoryListResponse = z.infer<typeof InsightHistoryListResponseSchema>;

// ---------------------------------------------------------------------------
// GET /workspaces/:wsId/insights/history/:insightId — response
// ---------------------------------------------------------------------------

/**
 * Full insight detail, including the complete `source_data_ref` (the same
 * JSONB object as the list view — no truncation in either shape, but the
 * detail endpoint exists as a stable single-resource fetch for deep links
 * and Transparency Mode (PRD §9.3)).
 *
 * @example
 * {
 *   "id": "a1b2c3d4-...",
 *   "subject_type": "developer",
 *   "subject_id": "8f3e2a10-...",
 *   "subject_name": "Priya Shah",
 *   "period_date": "2026-06-12",
 *   "type": "recognition",
 *   "severity": "info",
 *   "body": "You kept a consistent commit rhythm this week, with active days on 5 of the last 7.",
 *   "confidence": "high",
 *   "source_data_ref": {
 *     "metricKey": "dev_daily_aggregates",
 *     "periodStart": "2026-05-30",
 *     "periodEnd": "2026-06-12",
 *     "value": { "activeDays": 9, "windowDays": 14 }
 *   },
 *   "prompt_key": "developer_insight",
 *   "prompt_version": 1,
 *   "manager_feedback": null,
 *   "created_at": "2026-06-12T06:05:00.000Z"
 * }
 */
export const InsightHistoryDetailResponseSchema = InsightHistoryItemSchema;

export type InsightHistoryDetailResponse = z.infer<typeof InsightHistoryDetailResponseSchema>;

// ---------------------------------------------------------------------------
// GET /workspaces/:wsId/insights/history/weekly-summary — response
// ---------------------------------------------------------------------------

/**
 * @example
 * {
 *   "current_week": {
 *     "from": "2026-06-06",
 *     "to": "2026-06-13",
 *     "counts": { "recognition": 5, "flag": 3, "suggestion": 2, "anomaly": 1 }
 *   },
 *   "prior_week": {
 *     "from": "2026-05-30",
 *     "to": "2026-06-06",
 *     "counts": { "recognition": 3, "flag": 4, "suggestion": 1, "anomaly": 0 }
 *   }
 * }
 */
export const InsightHistoryWeeklySummaryResponseSchema = z.object({
  current_week: z.object({
    from:   z.string(),
    to:     z.string(),
    counts: z.object({
      recognition: z.number().int().nonnegative(),
      flag:        z.number().int().nonnegative(),
      suggestion:  z.number().int().nonnegative(),
      anomaly:     z.number().int().nonnegative(),
    }),
  }),
  prior_week: z.object({
    from:   z.string(),
    to:     z.string(),
    counts: z.object({
      recognition: z.number().int().nonnegative(),
      flag:        z.number().int().nonnegative(),
      suggestion:  z.number().int().nonnegative(),
      anomaly:     z.number().int().nonnegative(),
    }),
  }),
});

export type InsightHistoryWeeklySummaryResponse = z.infer<typeof InsightHistoryWeeklySummaryResponseSchema>;
