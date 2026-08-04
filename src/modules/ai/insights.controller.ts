/**
 * Insights controller — route handlers for PRD Module 4.2 / §4.9 / §4.8.
 *
 * Route map (all under /api/v1, manager/admin only unless noted — RBAC
 * enforced by route middleware, not shown here):
 *   GET  /workspaces/:wsId/insights                        list
 *   GET  /workspaces/:wsId/insights/summary                summary
 *   POST /workspaces/:wsId/insights/:id/feedback           feedback
 *   GET  /workspaces/:wsId/insights/history/weekly-summary weekly summary (PRD §4.9)
 *   GET  /workspaces/:wsId/insights/history/:insightId     history detail (PRD §4.9)
 *   GET  /workspaces/:wsId/insights/history                history list (PRD §4.9)
 *
 * IMPORTANT — route registration order: `/insights/history/weekly-summary`
 * MUST be registered BEFORE `/insights/history/:insightId`, or the literal
 * segment "weekly-summary" will be captured as :insightId and fail UUID
 * validation.
 *
 * No ConsentGuard call here — InsightsService.list() already applies consent
 * projection (rows for non-consented developers are folded to anonymous
 * team-level entries before they reach this controller, Rules §4.2/§4.3).
 * The new /insights/history* endpoints (PRD §4.9) instead FILTER non-
 * consented developer rows out entirely for non-self viewers — see
 * listInsightHistory below.
 *
 * Rules §8.3.1 — every request validated with Zod at this boundary.
 */

import { z }                            from 'zod';
import { AppError, buildErrorEnvelope } from '../../shared/errors/codes.js';
import type { Request, Response }       from '../http/types.js';
import type { InsightsService }          from './insights.service.js';
import type { WorkspaceId, UserId, MembershipId } from '../../shared/types/branded.js';
import {
  ListInsightsQuerySchema,
  InsightsSummaryQuerySchema,
  InsightFeedbackBodySchema,
  ShareInsightBodySchema,
  SharedWithMeQuerySchema,
  ListInsightHistoryQuerySchema,
} from './insights.schemas.js';

const WorkspaceIdParam = z.object({ workspaceId: z.string().uuid() });
const InsightIdParam   = z.object({ workspaceId: z.string().uuid(), insightId: z.string().uuid() });

/** Extracts the caller's own membership ID, if present (self-view exception, PRD §4.9). */
function callerMembershipId(req: Request): MembershipId | undefined {
  return (req as unknown as { membership?: { id: MembershipId } }).membership?.id;
}

// ---------------------------------------------------------------------------
// GET /workspaces/:wsId/insights
// ---------------------------------------------------------------------------

/**
 * @openapi GET /api/v1/workspaces/{workspaceId}/insights
 * Lists AI-generated insights for the workspace, newest first, filterable by
 * type/severity/subject/date range (PRD §4.9). Rows for non-consented
 * developers are returned as anonymous subject_type='team' entries with
 * subject_name=null — never by name (Rules §4.2/§4.3).
 *
 * @example all warning+critical flags from the last 7 days
 * GET /api/v1/workspaces/ws-uuid/insights?type=flag&severity=warning&from=2026-06-06&to=2026-06-12
 *
 * @example all insights for one project
 * GET /api/v1/workspaces/ws-uuid/insights?subject_type=project&subject_id=proj-uuid
 *
 * @example response
 * {
 *   "items": [
 *     {
 *       "id": "a1b2c3d4-...",
 *       "subject_type": "developer",
 *       "subject_id": "8f3e2a10-...",
 *       "subject_name": "Priya Shah",
 *       "period_date": "2026-06-12",
 *       "type": "recognition",
 *       "severity": "info",
 *       "body": "Priya Shah stayed active with commits on 9 of the last 14 days.",
 *       "confidence": "high",
 *       "source_data_ref": { "metricKey": "recognition", "periodStart": "2026-05-30", "periodEnd": "2026-06-12", "value": { "activeDays": 9, "windowDays": 14 } },
 *       "prompt_key": "developer_insight",
 *       "prompt_version": 2,
 *       "manager_feedback": null,
 *       "created_at": "2026-06-12T06:05:00.000Z"
 *     }
 *   ],
 *   "next_cursor": null
 * }
 *
 * @example developer-level pattern insight — late-night/weekend commits, gentle nudge framing, not a flag (PRD §4.3)
 * {
 *   "id": "e5f6a7b8-...",
 *   "subject_type": "developer",
 *   "subject_id": "8f3e2a10-...",
 *   "subject_name": "Priya Shah",
 *   "period_date": "2026-06-12",
 *   "type": "suggestion",
 *   "severity": "info",
 *   "body": "Priya Shah has logged 9 of 20 commits during late-night or weekend hours this period — worth a check-in on workload and pace.",
 *   "confidence": "medium",
 *   "source_data_ref": { "metricKey": "pattern", "periodStart": "2026-05-30", "periodEnd": "2026-06-12", "value": { "lateNightCommits": 5, "weekendCommits": 4, "totalCommits": 20 } },
 *   "prompt_key": "developer_insight",
 *   "prompt_version": 2,
 *   "manager_feedback": null,
 *   "created_at": "2026-06-12T06:05:00.000Z"
 * }
 *
 * @example developer-level commit_quality insight — week-over-week decline in message_quality sub-score (PRD §4.3)
 * {
 *   "id": "f6a7b8c9-...",
 *   "subject_type": "developer",
 *   "subject_id": "8f3e2a10-...",
 *   "subject_name": "Priya Shah",
 *   "period_date": "2026-06-12",
 *   "type": "flag",
 *   "severity": "info",
 *   "body": "Priya Shah's commit message quality score has declined from 78 to 60 over this period — adding a short note on the \"why\" in commit messages can help here.",
 *   "confidence": "medium",
 *   "source_data_ref": { "metricKey": "commit_quality", "periodStart": "2026-05-30", "periodEnd": "2026-06-12", "value": { "from": 78, "to": 60 } },
 *   "prompt_key": "developer_insight",
 *   "prompt_version": 2,
 *   "manager_feedback": null,
 *   "created_at": "2026-06-12T06:05:00.000Z"
 * }
 *
 * @example developer-level collaboration insight — PRs authored with no reviews logged, framed as opportunity (PRD §4.3)
 * {
 *   "id": "a7b8c9d0-...",
 *   "subject_type": "developer",
 *   "subject_id": "8f3e2a10-...",
 *   "subject_name": "Priya Shah",
 *   "period_date": "2026-06-12",
 *   "type": "suggestion",
 *   "severity": "info",
 *   "body": "Priya Shah opened 3 pull request(s) this period without logging any reviews — pairing some review time with your own PR work can help spread context across the team.",
 *   "confidence": "medium",
 *   "source_data_ref": { "metricKey": "collaboration", "periodStart": "2026-05-30", "periodEnd": "2026-06-12", "value": { "prsAuthored": 3, "prsReviewed": 0 } },
 *   "prompt_key": "developer_insight",
 *   "prompt_version": 2,
 *   "manager_feedback": null,
 *   "created_at": "2026-06-12T06:05:00.000Z"
 * }
 *
 * @example developer-level anomaly insight — non-consented developer, folded to anonymous team signal (PRD §4.3)
 * {
 *   "id": "b2c3d4e5-...",
 *   "subject_type": "team",
 *   "subject_id": "ws-uuid",
 *   "subject_name": null,
 *   "period_date": "2026-06-12",
 *   "type": "anomaly",
 *   "severity": "warning",
 *   "body": "developer_8f3e2a10 has been quiet since 2026-06-09 (2 working day(s)) after an active stretch — worth a quick check-in.",
 *   "confidence": "medium",
 *   "source_data_ref": { "metricKey": "anomaly", "periodStart": "2026-06-09", "periodEnd": "2026-06-12", "value": { "inactiveWorkingDays": 2 } },
 *   "prompt_key": "developer_insight",
 *   "prompt_version": 2,
 *   "manager_feedback": null,
 *   "created_at": "2026-06-12T06:05:00.000Z"
 * }
 *
 * @example team-level insight (PRD §4.5 — always anonymous, no consent guard)
 * GET /api/v1/workspaces/ws-uuid/insights?subject_type=team
 * {
 *   "items": [
 *     {
 *       "id": "d4e5f6a7-...",
 *       "subject_type": "team",
 *       "subject_id": "ws-uuid",
 *       "subject_name": null,
 *       "period_date": "2026-06-12",
 *       "type": "flag",
 *       "severity": "warning",
 *       "body": "Commit activity is concentrated among a small number of contributors this period.",
 *       "confidence": "medium",
 *       "source_data_ref": { "metricKey": "load_imbalance", "periodStart": "2026-05-30", "periodEnd": "2026-06-12", "value": 1 },
 *       "prompt_key": "team_insight",
 *       "prompt_version": 2,
 *       "manager_feedback": null,
 *       "created_at": "2026-06-12T06:05:00.000Z"
 *     }
 *   ],
 *   "next_cursor": null
 * }
 *
 * @example project-level velocity insight (PRD §4.4 — Starter and Growth, workspace-visible)
 * GET /api/v1/workspaces/ws-uuid/insights?subject_type=project&subject_id=proj-uuid
 * {
 *   "items": [
 *     {
 *       "id": "e5f6a7b8-...",
 *       "subject_type": "project",
 *       "subject_id": "proj-uuid",
 *       "subject_name": "Billing Service",
 *       "period_date": "2026-06-12",
 *       "type": "recognition",
 *       "severity": "info",
 *       "body": "Commit activity for Billing Service increased by 35% compared to the prior week.",
 *       "confidence": "medium",
 *       "source_data_ref": { "metricKey": "velocity", "periodStart": "2026-06-01", "periodEnd": "2026-06-12", "value": { "deltaPct": 35, "fromCommits": 20, "toCommits": 27 } },
 *       "prompt_key": "project_insight",
 *       "prompt_version": 2,
 *       "manager_feedback": null,
 *       "created_at": "2026-06-12T06:05:00.000Z"
 *     }
 *   ],
 *   "next_cursor": null
 * }
 *
 * @example project-level concentration_risk insight — developer lacks individual consent, name redacted (PRD §4.4)
 * {
 *   "id": "f6a7b8c9-...",
 *   "subject_type": "project",
 *   "subject_id": "proj-uuid",
 *   "subject_name": "Billing Service",
 *   "period_date": "2026-06-12",
 *   "type": "flag",
 *   "severity": "warning",
 *   "body": "Commit activity for Billing Service is concentrated, with one developer accounting for 85% of commits this period.",
 *   "confidence": "medium",
 *   "source_data_ref": { "metricKey": "concentration_risk", "periodStart": "2026-06-06", "periodEnd": "2026-06-12", "value": { "concentrationPct": 85 } },
 *   "prompt_key": "project_insight",
 *   "prompt_version": 2,
 *   "manager_feedback": null,
 *   "created_at": "2026-06-12T06:05:00.000Z"
 * }
 *
 * @example project-level concentration_risk insight — developer has individual_consent + ai_narrative_consent, named (PRD §4.4)
 * {
 *   "id": "a7b8c9d0-...",
 *   "subject_type": "project",
 *   "subject_id": "proj-uuid",
 *   "subject_name": "Billing Service",
 *   "period_date": "2026-06-12",
 *   "type": "flag",
 *   "severity": "warning",
 *   "body": "Commit activity for Billing Service is concentrated, with Priya Shah accounting for 85% of commits this period.",
 *   "confidence": "medium",
 *   "source_data_ref": { "metricKey": "concentration_risk", "periodStart": "2026-06-06", "periodEnd": "2026-06-12", "value": { "concentrationPct": 85 } },
 *   "prompt_key": "project_insight",
 *   "prompt_version": 2,
 *   "manager_feedback": null,
 *   "created_at": "2026-06-12T06:05:00.000Z"
 * }
 *
 * @example project-level pr_bottleneck insight (PRD §4.4 — PR open > 72h with no review activity)
 * {
 *   "id": "b8c9d0e1-...",
 *   "subject_type": "project",
 *   "subject_id": "proj-uuid",
 *   "subject_name": "Billing Service",
 *   "period_date": "2026-06-12",
 *   "type": "flag",
 *   "severity": "warning",
 *   "body": "Billing Service has 1 pull request(s) open for more than 72 hours with no review activity, the oldest for 96 hours.",
 *   "confidence": "high",
 *   "source_data_ref": { "metricKey": "pr_bottleneck", "periodStart": "2026-06-12", "periodEnd": "2026-06-12", "value": { "staleCount": 1, "oldestAgeHours": 96, "prIds": ["c1d2e3f4-..."] } },
 *   "prompt_key": "project_insight",
 *   "prompt_version": 2,
 *   "manager_feedback": null,
 *   "created_at": "2026-06-12T06:05:00.000Z"
 * }
 */
export async function listInsights(req: Request, res: Response, service: InsightsService): Promise<void> {
  const { workspaceId } = WorkspaceIdParam.parse(req.params);
  const query           = ListInsightsQuerySchema.parse(req.query);

  const result = await service.list(workspaceId as WorkspaceId, {
    type:        query.type,
    severity:    query.severity,
    subjectType: query.subject_type,
    subjectId:   query.subject_id,
    fromDate:    query.from,
    toDate:      query.to,
    cursorId:    query.cursor,
    pageSize:    query.page_size,
  });

  res.status(200).json({ items: result.items, next_cursor: result.nextCursor });
}

// ---------------------------------------------------------------------------
// GET /workspaces/:wsId/insights/summary
// ---------------------------------------------------------------------------

/**
 * @openapi GET /api/v1/workspaces/{workspaceId}/insights/summary
 * Returns insight counts by type for a date range — recognition/flag/
 * suggestion/anomaly (PRD §4.9 weekly summary).
 *
 * @example
 * GET /api/v1/workspaces/ws-uuid/insights/summary?from=2026-06-06&to=2026-06-12
 *
 * @example response
 * {
 *   "from": "2026-06-06",
 *   "to": "2026-06-12",
 *   "counts": { "recognition": 4, "flag": 2, "suggestion": 1, "anomaly": 0 }
 * }
 */
export async function getInsightsSummary(req: Request, res: Response, service: InsightsService): Promise<void> {
  const { workspaceId } = WorkspaceIdParam.parse(req.params);
  const query           = InsightsSummaryQuerySchema.parse(req.query);

  const result = await service.summary(workspaceId as WorkspaceId, query.from, query.to);
  res.status(200).json(result);
}

// ---------------------------------------------------------------------------
// POST /workspaces/:wsId/insights/:insightId/feedback
// ---------------------------------------------------------------------------

/**
 * @openapi POST /api/v1/workspaces/{workspaceId}/insights/{insightId}/feedback
 * Manager marks an insight as accurate or inaccurate (PRD §4.8 quality
 * control). Writes audit_log in the same transaction (Rules §4.7.1).
 *
 * @example mark inaccurate
 * { "feedback": "inaccurate" }
 *
 * @example response
 * {
 *   "id": "a1b2c3d4-...",
 *   "manager_feedback": "inaccurate",
 *   "feedback_at": "2026-06-12T10:00:00.000Z"
 * }
 */
export async function submitInsightFeedback(req: Request, res: Response, service: InsightsService): Promise<void> {
  const { workspaceId, insightId } = InsightIdParam.parse(req.params);
  const body                       = InsightFeedbackBodySchema.parse(req.body);
  const actorUserId                = req.user.userId as UserId;

  const result = await service.recordFeedback(workspaceId as WorkspaceId, insightId, actorUserId, body.feedback);

  res.status(200).json({
    id:               result.id,
    manager_feedback: result.manager_feedback,
    feedback_at:      result.feedback_at.toISOString(),
  });
}

// ---------------------------------------------------------------------------
// POST /workspaces/:wsId/insights/:insightId/share
// ---------------------------------------------------------------------------

/**
 * @openapi POST /api/v1/workspaces/{workspaceId}/insights/{insightId}/share
 * Manager edit-before-share (PRD §4.8). The manager may edit the AI-drafted
 * body before sharing it with the developer the insight is about. Both the
 * original and edited bodies are persisted; `audit_log` is written in the
 * same transaction (Rules §4.7.1).
 *
 * Only insights with `subject_type: "developer"` and consent granted
 * (`is_aggregate_only: false`) may be shared — sharing an anonymous,
 * aggregate-only insight would leak the underlying individual signal
 * (PRD §4.3). The server returns `403 CONSENT_NOT_GRANTED` otherwise.
 *
 * @example share the AI-drafted body unchanged
 * { "edited_body": "You kept a consistent commit rhythm this week, with active days on 5 of the last 7." }
 *
 * @example share a manager-edited version
 * { "edited_body": "Nice consistency this week — keep it up! Let's pair on the auth refactor next." }
 *
 * @example response
 * {
 *   "id": "c3d4e5f6-2222-4444-8888-000000000002",
 *   "insight_id": "a1b2c3d4-1111-4444-8888-000000000001",
 *   "shared_with_membership_id": "8f3e2a10-0000-4444-8888-000000000003",
 *   "original_body": "You kept a consistent commit rhythm this week, with active days on 5 of the last 7.",
 *   "edited_body": "Nice consistency this week — keep it up! Let's pair on the auth refactor next.",
 *   "created_at": "2026-06-12T10:05:00.000Z"
 * }
 */
export async function shareInsight(req: Request, res: Response, service: InsightsService): Promise<void> {
  const { workspaceId, insightId } = InsightIdParam.parse(req.params);
  const body                       = ShareInsightBodySchema.parse(req.body);
  const actorUserId                = req.user.userId as UserId;

  const result = await service.shareInsight(workspaceId as WorkspaceId, insightId, actorUserId, body.edited_body);

  res.status(200).json({
    id:                        result.id,
    insight_id:                result.insight_id,
    shared_with_membership_id: result.shared_with_membership_id,
    original_body:             result.original_body,
    edited_body:               result.edited_body,
    created_at:                result.created_at.toISOString(),
  });
}

// ---------------------------------------------------------------------------
// GET /workspaces/:wsId/insights/shared-with-me
// ---------------------------------------------------------------------------

/**
 * @openapi GET /api/v1/workspaces/{workspaceId}/insights/shared-with-me
 * Developer's personal view of insights a manager has shared with them
 * (PRD §4.8/§9). A developer always sees their own data — no ConsentGuard
 * call is needed; the query is scoped to the caller's own membership ID.
 *
 * @example
 * GET /api/v1/workspaces/ws-uuid/insights/shared-with-me?page_size=20
 *
 * @example response
 * {
 *   "items": [
 *     {
 *       "id": "c3d4e5f6-2222-4444-8888-000000000002",
 *       "insight_id": "a1b2c3d4-1111-4444-8888-000000000001",
 *       "edited_body": "Nice consistency this week — keep it up! Let's pair on the auth refactor next.",
 *       "created_at": "2026-06-12T10:05:00.000Z"
 *     }
 *   ],
 *   "next_cursor": null
 * }
 */
export async function listSharedWithMe(req: Request, res: Response, service: InsightsService): Promise<void> {
  const { workspaceId } = WorkspaceIdParam.parse(req.params);
  const query           = SharedWithMeQuerySchema.parse(req.query);

  const membershipId = (req as unknown as { membership?: { id: MembershipId } }).membership?.id;
  if (!membershipId) throw new AppError('MEMBERSHIP_NOT_FOUND', {});

  const result = await service.listSharedWithMe(workspaceId as WorkspaceId, membershipId, {
    cursorId: query.cursor,
    pageSize: query.page_size,
  });

  res.status(200).json({
    items: result.items.map((row) => ({
      id:          row.id,
      insight_id:  row.insight_id,
      edited_body: row.edited_body,
      created_at:  row.created_at.toISOString(),
    })),
    next_cursor: result.nextCursor,
  });
}

// ---------------------------------------------------------------------------
// GET /workspaces/:wsId/insights/prompt-analytics
// ---------------------------------------------------------------------------

/**
 * @openapi GET /api/v1/workspaces/{workspaceId}/insights/prompt-analytics
 * Ranks `(prompt_key, prompt_version)` by manager feedback accuracy rate
 * (PRD §4.8 — "an analytics view ranks prompt versions by accuracy feedback
 * rate"). Aggregate counts only, no individual developer data — admin-only,
 * no ConsentGuard required (Rules §4.2.1).
 *
 * @example
 * GET /api/v1/workspaces/ws-uuid/insights/prompt-analytics
 *
 * @example response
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
export async function getPromptVersionAccuracy(req: Request, res: Response, service: InsightsService): Promise<void> {
  const { workspaceId } = WorkspaceIdParam.parse(req.params);

  const items = await service.promptAnalytics(workspaceId as WorkspaceId);

  res.status(200).json({
    items: items.map((row) => ({
      prompt_key:       row.prompt_key,
      prompt_version:   row.prompt_version,
      total_insights:   row.total_insights,
      feedback_count:   row.feedback_count,
      accurate_count:   row.accurate_count,
      inaccurate_count: row.inaccurate_count,
      accuracy_rate:    row.accuracy_rate,
    })),
  });
}

// ---------------------------------------------------------------------------
// GET /workspaces/:wsId/insights/history
// ---------------------------------------------------------------------------

/**
 * @openapi GET /api/v1/workspaces/{workspaceId}/insights/history
 * Insight History (PRD §4.9) — workspace-wide, filterable by type, severity,
 * subject_type/subject_id, and date range, newest-first by created_at
 * (cursor pagination, max 100 per page).
 *
 * Consent (PRD §4.9, Rules §4.2): unlike GET /insights (which folds
 * non-consented developer rows to anonymous subject_type='team'), this
 * endpoint FILTERS those rows out entirely for other viewers — they do not
 * appear in `items` at all. A developer viewing their own history
 * (subject_id matches the caller's membership) always sees their own rows,
 * regardless of consent state.
 *
 * @example all warning+critical flags from the last 7 days
 * GET /api/v1/workspaces/ws-uuid/insights/history?type=flag&severity=warning&from=2026-06-06&to=2026-06-13
 *
 * @example all insights about one developer (self-view or consented)
 * GET /api/v1/workspaces/ws-uuid/insights/history?subject_type=developer&subject_id=8f3e2a10-...
 *
 * @example page 2
 * GET /api/v1/workspaces/ws-uuid/insights/history?cursor=eyJjcmVhdGVkQXQiOiIyMDI2LTA2LTEyVDA2OjA1OjAwLjAwMFoiLCJpZCI6ImExYjJjM2Q0LS4uLiJ9
 *
 * @example response — manager view (consented developer named, non-consented developer rows filtered out entirely)
 * {
 *   "items": [
 *     {
 *       "id": "a1b2c3d4-...",
 *       "subject_type": "developer",
 *       "subject_id": "8f3e2a10-...",
 *       "subject_name": "Priya Shah",
 *       "period_date": "2026-06-12",
 *       "type": "recognition",
 *       "severity": "info",
 *       "body": "You kept a consistent commit rhythm this week, with active days on 5 of the last 7.",
 *       "confidence": "high",
 *       "source_data_ref": { "metricKey": "dev_daily_aggregates", "periodStart": "2026-05-30", "periodEnd": "2026-06-12", "value": { "activeDays": 9 } },
 *       "prompt_key": "developer_insight",
 *       "prompt_version": 1,
 *       "manager_feedback": null,
 *       "created_at": "2026-06-12T06:05:00.000Z"
 *     },
 *     {
 *       "id": "c3d4e5f6-...",
 *       "subject_type": "project",
 *       "subject_id": "proj-uuid",
 *       "subject_name": "Billing Service",
 *       "period_date": "2026-06-12",
 *       "type": "suggestion",
 *       "severity": "info",
 *       "body": "Commit activity for Billing Service increased by 35% compared to the prior week.",
 *       "confidence": "medium",
 *       "source_data_ref": { "metricKey": "velocity", "periodStart": "2026-06-01", "periodEnd": "2026-06-12", "value": { "deltaPct": 35 } },
 *       "prompt_key": "project_insight",
 *       "prompt_version": 1,
 *       "manager_feedback": null,
 *       "created_at": "2026-06-12T06:00:00.000Z"
 *     }
 *   ],
 *   "next_cursor": null
 * }
 *
 * @example response — developer's own self-view (sees their own non-consented insight)
 * {
 *   "items": [
 *     {
 *       "id": "b2c3d4e5-...",
 *       "subject_type": "developer",
 *       "subject_id": "8f3e2a10-...",
 *       "subject_name": "Priya Shah",
 *       "period_date": "2026-06-12",
 *       "type": "flag",
 *       "severity": "warning",
 *       "body": "Your activity dropped sharply compared to your recent baseline.",
 *       "confidence": "medium",
 *       "source_data_ref": { "metricKey": "dev_daily_aggregates", "periodStart": "2026-05-30", "periodEnd": "2026-06-12", "value": { "activeDays": 1 } },
 *       "prompt_key": "developer_insight",
 *       "prompt_version": 1,
 *       "manager_feedback": null,
 *       "created_at": "2026-06-12T06:05:00.000Z"
 *     }
 *   ],
 *   "next_cursor": null
 * }
 */
export async function listInsightHistory(req: Request, res: Response, service: InsightsService): Promise<void> {
  const { workspaceId } = WorkspaceIdParam.parse(req.params);
  const query           = ListInsightHistoryQuerySchema.parse(req.query);

  const result = await service.listHistory(workspaceId as WorkspaceId, {
    type:        query.type,
    severity:    query.severity,
    subjectType: query.subject_type,
    subjectId:   query.subject_id,
    fromDate:    query.from,
    toDate:      query.to,
    cursor:      query.cursor,
    pageSize:    query.page_size,
  }, callerMembershipId(req));

  res.status(200).json({ items: result.items, next_cursor: result.nextCursor });
}

// ---------------------------------------------------------------------------
// GET /workspaces/:wsId/insights/history/:insightId
// ---------------------------------------------------------------------------

/**
 * @openapi GET /api/v1/workspaces/{workspaceId}/insights/history/{insightId}
 * Insight History detail (PRD §4.9) — full insight including the complete
 * `source_data_ref` (Transparency Mode, PRD §9.3).
 *
 * Consent (Rules §4.2): returns `404 NOT_FOUND` for a non-consented
 * developer-subject insight unless the caller is that developer (self-view
 * exception) — a 404 rather than 403 so the response does not confirm the
 * existence of a filtered-out insight.
 *
 * @example
 * GET /api/v1/workspaces/ws-uuid/insights/history/a1b2c3d4-...
 *
 * @example response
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
 *
 * @example error response — filtered insight (non-consented developer, viewed by a manager)
 * {
 *   "error": {
 *     "code": "NOT_FOUND",
 *     "message": "Resource not found.",
 *     "details": { "resource": "insight" },
 *     "correlation_id": "..."
 *   }
 * }
 */
export async function getInsightHistoryDetail(req: Request, res: Response, service: InsightsService): Promise<void> {
  const { workspaceId, insightId } = InsightIdParam.parse(req.params);

  const result = await service.getHistoryDetail(workspaceId as WorkspaceId, insightId, callerMembershipId(req));

  res.status(200).json(result);
}

// ---------------------------------------------------------------------------
// GET /workspaces/:wsId/insights/history/weekly-summary
// ---------------------------------------------------------------------------

/**
 * @openapi GET /api/v1/workspaces/{workspaceId}/insights/history/weekly-summary
 * Insight History weekly summary (PRD §4.9) — counts of recognitions/flags/
 * suggestions/anomalies created in the past 7 days, compared to the prior
 * 7-day period. Applies the same consent filter as
 * GET /insights/history — non-consented developer-subject insights are
 * excluded from both windows unless the caller is that developer.
 *
 * @example
 * GET /api/v1/workspaces/ws-uuid/insights/history/weekly-summary
 *
 * @example response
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
export async function getInsightHistoryWeeklySummary(req: Request, res: Response, service: InsightsService): Promise<void> {
  const { workspaceId } = WorkspaceIdParam.parse(req.params);

  const result = await service.weeklySummaryComparison(workspaceId as WorkspaceId, callerMembershipId(req));

  res.status(200).json(result);
}

// ---------------------------------------------------------------------------
// Error handler
// ---------------------------------------------------------------------------

export function insightsErrorHandler(err: unknown, req: Request, res: Response): void {
  const cid = (req.headers?.['x-correlation-id'] as string) ?? 'unknown';
  if (err instanceof AppError) { res.status(err.status).json(buildErrorEnvelope(err, cid)); return; }
  if (err instanceof z.ZodError) { res.status(400).json(buildErrorEnvelope(new AppError('VALIDATION_ERROR', { issues: err.issues }), cid)); return; }
  res.status(500).json(buildErrorEnvelope(new AppError('INTERNAL_ERROR'), cid));
}
