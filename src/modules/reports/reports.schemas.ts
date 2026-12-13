/**
 * reports.schemas.ts — Zod schemas for Module 5.1 Daily Report Engine API.
 *
 * Endpoints:
 *   GET  /workspaces/:workspaceId/reports              — list (cursor-paginated)
 *   GET  /workspaces/:workspaceId/reports/:reportId    — full payload
 *   POST /workspaces/:workspaceId/admin/reports/regenerate — admin-only
 *
 * Report payloads contain consent-gated individual data inside
 * `sections[].payload` for `section_key = 'per_member'`. The schema describes
 * the documented shapes; actual consent filtering happens in
 * reports.service.ts before a response is built (Rules §4.2).
 */

import { z } from 'zod';

// ---------------------------------------------------------------------------
// Query params
// ---------------------------------------------------------------------------

/**
 * Query for GET /workspaces/:workspaceId/reports
 *
 * @example
 * { type: "daily", from: "2026-06-01", to: "2026-06-13", status: "delivered", page_size: 20 }
 */
export const ReportsListQuerySchema = z.object({
  type:      z.enum(['daily', 'weekly']).optional(),
  from:      z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Must be YYYY-MM-DD').optional(),
  to:        z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Must be YYYY-MM-DD').optional(),
  /**
   * Filter by report status. 'deleted' is never returned regardless of this
   * filter — soft-deleted reports are hidden from the list endpoint (PRD §13.1).
   */
  status:    z.enum(['pending', 'generating', 'delivered', 'failed', 'skipped']).optional(),
  /** Opaque cursor — pass back the `nextCursor` value verbatim. */
  cursor:    z.string().optional(),
  page_size: z.coerce.number().int().min(1).max(100).default(20),
}).refine(
  (q) => !q.from || !q.to || q.from <= q.to,
  { message: '`from` must be on or before `to`', path: ['to'] },
);
export type ReportsListQuery = z.infer<typeof ReportsListQuerySchema>;

// ---------------------------------------------------------------------------
// Response schemas
// ---------------------------------------------------------------------------

/**
 * Holiday/leave context for a report — PRD §5.5. `coveredDates` lists every
 * workspace-local calendar date whose activity was aggregated into this
 * report; for a normal day this is `[periodDate]`, for a Monday report that
 * rolled forward a held weekend it is `[Saturday, Sunday, Monday]`.
 * `metadata.holiday`/`holidayReason` are set when `periodDate` (or any
 * covered date) was a declared holiday with team activity. `metadata.leave`
 * is the admin-visible roster of developers on leave for the covered dates
 * (Module 1) — independent of consent and of `per_member` inclusion.
 *
 * @example
 * { "holiday": true, "holidayReason": "Gandhi Jayanti", "leave": [
 *     { "membershipId": "8b1f...e2", "startDate": "2026-06-13", "endDate": "2026-06-15" }
 * ] }
 */
export const ReportMetadataSchema = z.object({
  holiday:       z.boolean(),
  holidayReason: z.string().nullable(),
  leave: z.array(z.object({
    membershipId: z.string().uuid(),
    startDate:    z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    endDate:      z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  })),
});
export type ReportMetadata = z.infer<typeof ReportMetadataSchema>;

/**
 * Summary record returned by the list endpoint — does not include sections.
 *
 * @example
 * {
 *   "id": "8f14e2a1-2b3c-4d5e-9f0a-1b2c3d4e5f6a",
 *   "workspaceId": "ws-uuid",
 *   "type": "daily",
 *   "periodDate": "2026-06-13",
 *   "status": "delivered",
 *   "error": null,
 *   "retryCount": 0,
 *   "generatedAt": "2026-06-14T03:30:12.000Z",
 *   "createdAt": "2026-06-14T03:30:00.000Z",
 *   "coveredDates": ["2026-06-13", "2026-06-14", "2026-06-15"],
 *   "metadata": { "holiday": false, "holidayReason": null, "leave": [] },
 *   "skipReason": null
 * }
 *
 * @example skipped (Free-plan workspace — daily reports are Starter/Growth only, PRD §5.2/§12.1)
 * {
 *   "id": "2b3c4d5e-6f7a-4b8c-9d0e-1f2a3b4c5d6e",
 *   "workspaceId": "ws-uuid",
 *   "type": "daily",
 *   "periodDate": "2026-06-13",
 *   "status": "skipped",
 *   "error": null,
 *   "retryCount": 0,
 *   "generatedAt": null,
 *   "createdAt": "2026-06-14T03:30:00.000Z",
 *   "coveredDates": [],
 *   "metadata": { "holiday": false, "holidayReason": null, "leave": [] },
 *   "skipReason": "plan_not_eligible"
 * }
 */
export const ReportSummarySchema = z.object({
  id:           z.string().uuid(),
  workspaceId:  z.string().uuid(),
  type:         z.enum(['daily', 'weekly']),
  periodDate:   z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  status:       z.enum(['pending', 'generating', 'delivered', 'failed', 'skipped']),
  error:        z.string().nullable(),
  retryCount:   z.number().int(),
  generatedAt:  z.string().datetime().nullable(),
  createdAt:    z.string().datetime(),
  coveredDates: z.array(z.string().regex(/^\d{4}-\d{2}-\d{2}$/)),
  metadata:     ReportMetadataSchema,
  /** Set when `status = 'skipped'` — e.g. `'plan_not_eligible'` (Module 5.2 plan gating). NULL otherwise. */
  skipReason:   z.string().nullable(),
  /**
   * URL to the rendered PDF/HTML artifact in object storage (Module 5.4 / 13.2).
   * NULL until the export artifact has been generated.
   */
  artifactUrl:             z.string().url().nullable(),
  /** Total delivery attempts across all recipients and channels. 0 when none yet. */
  deliveryCount:           z.number().int(),
  /** Count of delivery rows with status 'failed' or 'bounced'. 0 when none. */
  deliveryFailureCount:    z.number().int(),
});
export type ReportSummary = z.infer<typeof ReportSummarySchema>;

/**
 * Module 5.2 Manager Daily Digest "header" section payload. `date` is
 * `periodDate` expressed in the workspace timezone (PRD §5.2) — the two are
 * always equal but kept as distinct fields per the spec's wording.
 * `activeMemberCount`, `totalCommits`, and `totalLinesChanged` are summed
 * across all active developers for the covered date(s) (Rules §4 — these
 * KPIs are workspace-aggregate and require no consent check).
 *
 * @example
 * {
 *   "workspaceName": "Acme Corp",
 *   "periodDate": "2026-06-13",
 *   "date": "2026-06-13",
 *   "timezone": "Asia/Calcutta",
 *   "generatedAt": "2026-06-14T03:30:12.000Z",
 *   "activeMemberCount": 3,
 *   "totalCommits": 14,
 *   "totalLinesChanged": 632
 * }
 */
export const ReportHeaderPayloadSchema = z.object({
  workspaceName:     z.string(),
  periodDate:        z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  /** `periodDate` in the workspace timezone — PRD §5.2 "date". */
  date:              z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  timezone:          z.string(),
  generatedAt:       z.string().datetime(),
  /** Count of active developers with any commit/PR/review activity on the covered date(s). */
  activeMemberCount: z.number().int(),
  /** Sum of total_commits across all active developers for the covered date(s). */
  totalCommits:      z.number().int(),
  /** Sum of (lines_added + lines_removed) across all active developers for the covered date(s). */
  totalLinesChanged: z.number().int(),
});

/**
 * Per-member section payload — present once per consented developer
 * (`decision = 'full'`). PRD §5.2: name, Commit Context Score (with
 * sub-scores), commits, lines, files, projects, PRs, working window,
 * one-line AI summary, and any flags from Module 8 anomalies for this
 * developer. `scoreBreakdown` is `null` when `score` is `null` (fewer than 3
 * active days in the trailing 14-day window — PRD §3.6).
 *
 * @example
 * {
 *   "membershipId": "8b1f...e2",
 *   "fullName": "Asha Verma",
 *   "score": 78.5,
 *   "scoreBreakdown": {
 *     "consistency": 82,
 *     "depth": 70,
 *     "messageQuality": 88,
 *     "reviewParticipation": 65,
 *     "spread": 79
 *   },
 *   "totalCommits": 6,
 *   "linesAdded": 240,
 *   "linesRemoved": 58,
 *   "filesTouched": 11,
 *   "projectsTouched": 2,
 *   "prsOpened": 1,
 *   "prsMerged": 1,
 *   "reviewsSubmitted": 2,
 *   "activeWorkingWindow": { "firstCommitAt": "2026-06-13T03:12:00.000Z", "lastCommitAt": "2026-06-13T11:48:00.000Z" },
 *   "aiSummary": "Shipped the export pipeline fix and reviewed two PRs.",
 *   "flags": [ { "severity": "warning", "body": "Commit volume dropped 60% vs. the prior week." } ],
 *   "onLeave": false
 * }
 *
 * @example score not yet available (fewer than 3 active days in the trailing 14-day window)
 * {
 *   "membershipId": "1a2b...c3",
 *   "fullName": "Rohit Sen",
 *   "score": null,
 *   "scoreBreakdown": null,
 *   "totalCommits": 1,
 *   "linesAdded": 12,
 *   "linesRemoved": 0,
 *   "filesTouched": 1,
 *   "projectsTouched": 1,
 *   "prsOpened": 0,
 *   "prsMerged": 0,
 *   "reviewsSubmitted": 0,
 *   "activeWorkingWindow": { "firstCommitAt": "2026-06-13T09:00:00.000Z", "lastCommitAt": "2026-06-13T09:14:00.000Z" },
 *   "aiSummary": null,
 *   "flags": [],
 *   "onLeave": false
 * }
 */
export const ReportPerMemberPayloadSchema = z.object({
  membershipId:     z.string().uuid(),
  fullName:         z.string(),
  score:            z.number().nullable(),
  /** Five sub-scores 0..100 (PRD §3.6 weights: consistency 25%, depth 20%, messageQuality 20%, reviewParticipation 20%, spread 15%). Null when `score` is null. */
  scoreBreakdown: z.object({
    consistency:         z.number(),
    depth:               z.number(),
    messageQuality:      z.number(),
    reviewParticipation: z.number(),
    spread:              z.number(),
  }).nullable(),
  totalCommits:     z.number().int(),
  linesAdded:       z.number().int(),
  linesRemoved:     z.number().int(),
  filesTouched:     z.number().int(),
  projectsTouched:  z.number().int(),
  prsOpened:        z.number().int(),
  prsMerged:        z.number().int(),
  reviewsSubmitted: z.number().int(),
  /** First..last commit timestamps for the covered date(s) — PRD §5.2 "active working window". */
  activeWorkingWindow: z.object({
    firstCommitAt: z.string().datetime().nullable(),
    lastCommitAt:  z.string().datetime().nullable(),
  }),
  aiSummary:        z.string().nullable(),
  /** Module 8 anomaly flags for this developer (severity 'warning'/'critical'). Empty array when none. */
  flags: z.array(z.object({
    severity: z.enum(['warning', 'critical']),
    body:     z.string(),
  })),
  onLeave:          z.boolean(),
});

/**
 * Aggregate rollup for developers without individual consent
 * (`decision = 'aggregate_only'` or `'blocked'`). No names, no score
 * breakdowns (Rules §4.3) — `label` is a neutral, non-attributing summary
 * string for direct display.
 *
 * @example
 * {
 *   "memberCount": 3,
 *   "label": "3 non-consented developers",
 *   "totalCommits": 14,
 *   "linesAdded": 512,
 *   "linesRemoved": 120,
 *   "prsOpened": 2,
 *   "prsMerged": 1
 * }
 *
 * @example no non-consented developers
 * {
 *   "memberCount": 0,
 *   "label": "0 non-consented developers",
 *   "totalCommits": 0,
 *   "linesAdded": 0,
 *   "linesRemoved": 0,
 *   "prsOpened": 0,
 *   "prsMerged": 0
 * }
 */
export const ReportAggregatePayloadSchema = z.object({
  memberCount:  z.number().int(),
  /** Neutral label for display, e.g. "3 non-consented developers" — never includes names (Rules §4.3). */
  label:        z.string(),
  totalCommits: z.number().int(),
  linesAdded:   z.number().int(),
  linesRemoved: z.number().int(),
  prsOpened:    z.number().int(),
  prsMerged:    z.number().int(),
});

/**
 * Project summary section — one entry per active project.
 *
 * @example
 * {
 *   "projects": [
 *     {
 *       "projectId": "9c2e...d1",
 *       "name": "Billing Service",
 *       "totalCommits": 9,
 *       "totalLinesChanged": 410,
 *       "activeContributors": 3,
 *       "prsOpened": 2,
 *       "prsMerged": 1,
 *       "avgPrCycleTimeSeconds": 86400,
 *       "oldestOpenPrAgeDays": 4
 *     }
 *   ]
 * }
 */
export const ReportProjectSummaryPayloadSchema = z.object({
  projects: z.array(z.object({
    projectId:             z.string().uuid(),
    name:                  z.string(),
    totalCommits:          z.number().int(),
    totalLinesChanged:     z.number().int(),
    activeContributors:    z.number().int(),
    prsOpened:             z.number().int(),
    prsMerged:             z.number().int(),
    avgPrCycleTimeSeconds: z.number().int().nullable(),
    oldestOpenPrAgeDays:   z.number().int().nullable(),
  })),
});

/**
 * Highlight-of-the-day section — PRD §5.2: the top project by velocity, and
 * (separately) the top contributor by Commit Context Score IF that developer
 * is consented. `topContributor` is `null` when no consented developer
 * qualifies (no commits, no score, or the top-scoring developer is not
 * consented) — the contributor highlight is omitted entirely rather than
 * naming a non-consented developer (Rules §4.3). `topProject` is `null` only
 * when the workspace has no active projects.
 *
 * @example both highlights present
 * {
 *   "topProject": { "projectId": "9c2e...d1", "name": "Billing Service", "body": "Billing Service led the day with 9 commits and 1 merged PR." },
 *   "topContributor": { "membershipId": "8b1f...e2", "fullName": "Asha Verma", "score": 78.5, "body": "Asha Verma led with a Commit Context Score of 78.5." }
 * }
 *
 * @example top contributor omitted (highest scorer is non-consented)
 * {
 *   "topProject": { "projectId": "9c2e...d1", "name": "Billing Service", "body": "Billing Service led the day with 9 commits and 1 merged PR." },
 *   "topContributor": null
 * }
 */
export const ReportHighlightPayloadSchema = z.object({
  topProject: z.object({
    projectId: z.string().uuid(),
    name:      z.string(),
    body:      z.string(),
  }).nullable(),
  topContributor: z.object({
    membershipId: z.string().uuid(),
    fullName:     z.string(),
    score:        z.number(),
    body:         z.string(),
  }).nullable(),
});

/**
 * Risk flags section — Module 4 insights with severity 'warning' or
 * 'critical' for the period. `subjectName` is null when the subject is a
 * developer without consent for this viewer (aggregate-only).
 *
 * @example
 * {
 *   "flags": [
 *     {
 *       "subjectType": "project",
 *       "subjectName": "Billing Service",
 *       "severity": "warning",
 *       "body": "Open PR cycle time increased 40% week-over-week."
 *     }
 *   ]
 * }
 */
export const ReportRiskFlagsPayloadSchema = z.object({
  flags: z.array(z.object({
    subjectType: z.enum(['developer', 'project', 'team']),
    subjectName: z.string().nullable(),
    severity:    z.enum(['warning', 'critical']),
    body:        z.string(),
  })),
});

/**
 * One report section, as returned by GET /reports/:id. `payload` shape
 * depends on `sectionKey` — see the per-section schemas above.
 *
 * @example
 * { "sectionKey": "header", "ordinal": 0, "payload": { "...": "ReportHeaderPayloadSchema" } }
 */
export const ReportSectionSchema = z.object({
  sectionKey: z.enum([
    'header',
    'per_member',
    'aggregate',
    'project_summary',
    'highlight',
    'risk_flags',
    'weekly_team_summary',
    'weekly_per_member',
    'weekly_aggregate',
    'weekly_highlight',
    'weekly_heartbeat',
    'weekly_manager_velocity',
    'weekly_manager_top_contributor',
    'weekly_manager_most_improved',
    'weekly_manager_project_momentum',
    'weekly_manager_pr_health',
    'weekly_manager_wow_chart',
    'weekly_workload_balance',
  ]),
  ordinal:    z.number().int(),
  payload:    z.record(z.string(), z.unknown()),
});
export type ReportSection = z.infer<typeof ReportSectionSchema>;

/**
 * One delivery attempt row — returned inside `deliverySummary` on the detail
 * endpoint. `recipientName` is pseudonymised at read time when
 * `workspace_flags.pseudonymise_names = true` (PRD §14.6, Rules §4.10.3).
 *
 * @example
 * {
 *   "id": "d1e2f3a4-b5c6-4d7e-8f9a-0b1c2d3e4f5a",
 *   "recipientUserId": "user-uuid",
 *   "recipientName": "Asha Verma",
 *   "channel": "email",
 *   "status": "delivered",
 *   "errorDetail": null,
 *   "attemptedAt": "2026-06-14T03:30:15.000Z",
 *   "deliveredAt": "2026-06-14T03:30:22.000Z",
 *   "createdAt": "2026-06-14T03:30:14.000Z"
 * }
 *
 * @example failed delivery
 * {
 *   "id": "e2f3a4b5-c6d7-4e8f-9a0b-1c2d3e4f5a6b",
 *   "recipientUserId": "user-uuid",
 *   "recipientName": "Rohit Sen",
 *   "channel": "email",
 *   "status": "bounced",
 *   "errorDetail": "Address unreachable — hard bounce",
 *   "attemptedAt": "2026-06-14T03:30:15.000Z",
 *   "deliveredAt": null,
 *   "createdAt": "2026-06-14T03:30:14.000Z"
 * }
 */
export const DeliveryItemSchema = z.object({
  id:               z.string().uuid(),
  recipientUserId:  z.string().uuid(),
  /** Pseudonymised when workspace_flags.pseudonymise_names = true. */
  recipientName:    z.string(),
  channel:          z.enum(['email', 'in_app']),
  status:           z.enum(['pending', 'sent', 'delivered', 'failed', 'bounced']),
  /** User-safe error summary. NULL on success. */
  errorDetail:      z.string().nullable(),
  attemptedAt:      z.string().datetime().nullable(),
  deliveredAt:      z.string().datetime().nullable(),
  createdAt:        z.string().datetime(),
});
export type DeliveryItem = z.infer<typeof DeliveryItemSchema>;

/**
 * Full report payload — GET /workspaces/:workspaceId/reports/:reportId.
 *
 * Consent note: `per_member` section payloads were frozen at generation time.
 * Consent is NOT re-evaluated on read. However, if `workspace_flags.pseudonymise_names`
 * was enabled AFTER report generation, `fullName` fields in `per_member` sections and
 * `recipientName` fields in `deliverySummary` are pseudonymised at read time
 * (PRD §14.6, Rules §4.10.3 — every output surface honours this flag).
 *
 * An audit_log entry `report.viewed` is written in the same transaction as this
 * read (PRD §11.8 — report views are one of the few READ operations that are audited).
 *
 * @example
 * {
 *   "id": "8f14e2a1-2b3c-4d5e-9f0a-1b2c3d4e5f6a",
 *   "workspaceId": "ws-uuid",
 *   "type": "daily",
 *   "periodDate": "2026-06-13",
 *   "status": "delivered",
 *   "error": null,
 *   "retryCount": 0,
 *   "generatedAt": "2026-06-14T03:30:12.000Z",
 *   "createdAt": "2026-06-14T03:30:00.000Z",
 *   "artifactUrl": null,
 *   "deliveryCount": 3,
 *   "deliveryFailureCount": 0,
 *   "sections": [
 *     { "sectionKey": "header", "ordinal": 0, "payload": { "...": "..." } },
 *     { "sectionKey": "per_member", "ordinal": 1, "payload": { "...": "..." } },
 *     { "sectionKey": "aggregate", "ordinal": 2, "payload": { "...": "..." } },
 *     { "sectionKey": "project_summary", "ordinal": 3, "payload": { "...": "..." } },
 *     { "sectionKey": "highlight", "ordinal": 4, "payload": { "...": "..." } },
 *     { "sectionKey": "risk_flags", "ordinal": 5, "payload": { "...": "..." } }
 *   ],
 *   "deliverySummary": [
 *     {
 *       "id": "d1e2f3a4-b5c6-4d7e-8f9a-0b1c2d3e4f5a",
 *       "recipientUserId": "user-uuid",
 *       "recipientName": "Asha Verma",
 *       "channel": "email",
 *       "status": "delivered",
 *       "errorDetail": null,
 *       "attemptedAt": "2026-06-14T03:30:15.000Z",
 *       "deliveredAt": "2026-06-14T03:30:22.000Z",
 *       "createdAt": "2026-06-14T03:30:14.000Z"
 *     }
 *   ]
 * }
 */
export const ReportDetailSchema = ReportSummarySchema.extend({
  sections:        z.array(ReportSectionSchema),
  deliverySummary: z.array(DeliveryItemSchema),
});
export type ReportDetail = z.infer<typeof ReportDetailSchema>;

/**
 * @example
 * {
 *   "workspaceId": "ws-uuid",
 *   "items": [
 *     {
 *       "id": "8f14e2a1-2b3c-4d5e-9f0a-1b2c3d4e5f6a",
 *       "workspaceId": "ws-uuid",
 *       "type": "daily",
 *       "periodDate": "2026-06-13",
 *       "status": "delivered",
 *       "error": null,
 *       "retryCount": 0,
 *       "generatedAt": "2026-06-14T03:30:12.000Z",
 *       "createdAt": "2026-06-14T03:30:00.000Z",
 *       "coveredDates": ["2026-06-13"],
 *       "metadata": { "holiday": false, "holidayReason": null, "leave": [] },
 *       "skipReason": null,
 *       "artifactUrl": null,
 *       "deliveryCount": 3,
 *       "deliveryFailureCount": 0
 *     }
 *   ],
 *   "nextCursor": "eyJwZXJpb2REYXRlIjoiMjAyNi0wNi0wMSJ9"
 * }
 */
export const ReportsListResponseSchema = z.object({
  workspaceId: z.string().uuid(),
  items:       z.array(ReportSummarySchema),
  nextCursor:  z.string().nullable(),
});
export type ReportsListResponse = z.infer<typeof ReportsListResponseSchema>;

// ---------------------------------------------------------------------------
// Delete report (admin-only soft-delete)
// ---------------------------------------------------------------------------

/**
 * Response for DELETE /workspaces/:workspaceId/reports/:reportId.
 * Returns the deleted report's key fields so the caller can confirm what was
 * removed — useful for audit UIs.
 *
 * @example
 * {
 *   "id": "8f14e2a1-2b3c-4d5e-9f0a-1b2c3d4e5f6a",
 *   "workspaceId": "ws-uuid",
 *   "type": "daily",
 *   "periodDate": "2026-06-13",
 *   "status": "deleted",
 *   "deletedAt": "2026-07-10T09:15:00.000Z"
 * }
 */
export const DeleteReportResponseSchema = z.object({
  id:           z.string().uuid(),
  workspaceId:  z.string().uuid(),
  type:         z.enum(['daily', 'weekly']),
  periodDate:   z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  status:       z.literal('deleted'),
  deletedAt:    z.string().datetime(),
});
export type DeleteReportResponse = z.infer<typeof DeleteReportResponseSchema>;

// ---------------------------------------------------------------------------
// Admin regenerate
// ---------------------------------------------------------------------------

/**
 * Body for POST /workspaces/:workspaceId/admin/reports/regenerate.
 *
 * Either a single `date` or a `from`/`to` range (inclusive), never both.
 * Range is capped at 31 days (REPORT_DATE_RANGE_INVALID).
 *
 * @example
 * { "type": "daily", "date": "2026-06-12" }
 *
 * @example
 * { "type": "daily", "from": "2026-06-01", "to": "2026-06-07" }
 */
// Daily regenerate: requires date or from+to.
const RegenerateDailyBodySchema = z.object({
  type: z.literal('daily'),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Must be YYYY-MM-DD').optional(),
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Must be YYYY-MM-DD').optional(),
  to:   z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Must be YYYY-MM-DD').optional(),
}).refine(
  (b) => (b.date && !b.from && !b.to) || (!b.date && b.from && b.to),
  { message: 'Provide either `date`, or both `from` and `to` (not both forms).', path: ['date'] },
).refine(
  (b) => !b.from || !b.to || b.from <= b.to,
  { message: '`from` must be on or before `to`', path: ['to'] },
);

// Weekly regenerate: requires week_start (the Monday of the ISO week).
const RegenerateWeeklyBodySchema = z.object({
  type:       z.literal('weekly'),
  week_start: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'week_start must be YYYY-MM-DD Monday'),
});

export const RegenerateReportsBodySchema = z.discriminatedUnion('type', [
  RegenerateDailyBodySchema,
  RegenerateWeeklyBodySchema,
]);
export type RegenerateReportsBody = z.infer<typeof RegenerateReportsBodySchema>;

/**
 * Response for POST /workspaces/:workspaceId/admin/reports/regenerate.
 * Lists the (re)created report rows in 'pending' status — generation runs
 * asynchronously via reports.daily.generate.
 *
 * @example
 * {
 *   "workspaceId": "ws-uuid",
 *   "queued": [
 *     { "periodDate": "2026-06-12", "reportId": "8f14e2a1-2b3c-4d5e-9f0a-1b2c3d4e5f6a", "status": "pending" }
 *   ]
 * }
 */
export const RegenerateReportsResponseSchema = z.object({
  workspaceId: z.string().uuid(),
  queued: z.array(z.object({
    periodDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    reportId:   z.string().uuid(),
    status:     z.enum(['pending', 'generating', 'delivered', 'failed', 'skipped', 'deleted']),
  })),
});
export type RegenerateReportsResponse = z.infer<typeof RegenerateReportsResponseSchema>;
