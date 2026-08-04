/**
 * NL Query controller — route handlers for PRD Module 4.7 Manager Natural
 * Language Query (Rules §4.8, migration 0032).
 *
 * Route map (all under /api/v1):
 *   POST /workspaces/:wsId/nl-query           submit a query (manager/admin only)
 *   GET  /workspaces/:wsId/nl-query/history   list the caller's own query history
 *
 * RBAC: manager/admin only — developers receive 403 FORBIDDEN_ROLE.
 * Plan gating: Growth-plan only — Starter/Free receive 403
 * AI_FEATURE_NOT_IN_PLAN with upgrade_to: 'growth' (NlQueryService /
 * AiGateService.assertNlQueryAllowed).
 * Rate limiting: 10/min and 50/day per manager membership — enforced by
 * inbound-rate-limit middleware BEFORE this handler runs; exceeding it
 * returns 429 RATE_LIMITED.
 *
 * THE HIGHEST-RISK INDIVIDUAL-DATA SURFACE IN THE PRODUCT (Rules §4.8) —
 * ConsentGuard is applied inside NlQueryService.submit() for every developer
 * surfaced in the underlying data, BEFORE the LLM prompt is composed.
 * Non-consented developers are redacted to anonymous handles
 * (developer_a, developer_b, ...) — irreversibly, even if the manager's
 * question names them.
 *
 * Rules §8.3.1 — every request validated with Zod at this boundary.
 */

import { z }                            from 'zod';
import { AppError, buildErrorEnvelope } from '../../shared/errors/codes.js';
import type { Request, Response }       from '../http/types.js';
import type { NlQueryService }           from './nl-query.service.js';
import type { WorkspaceId, UserId }      from '../../shared/types/branded.js';
import {
  SubmitNlQueryBodySchema,
  ListNlQueryHistoryQuerySchema,
} from './nl-query.schemas.js';

const WorkspaceIdParam = z.object({ workspaceId: z.string().uuid() });

/** Manager/admin-only guard — developers receive 403 FORBIDDEN_ROLE (PRD §4.7). */
function assertManagerOrAdmin(req: Request): void {
  if (req.activeMembership.role !== 'manager' && req.activeMembership.role !== 'admin') {
    throw new AppError('FORBIDDEN_ROLE', { reason: 'Only managers and admins may use the natural language query feature.' });
  }
}

// ---------------------------------------------------------------------------
// POST /workspaces/:wsId/nl-query
// ---------------------------------------------------------------------------

/**
 * @openapi POST /api/v1/workspaces/{workspaceId}/nl-query
 * Manager Natural Language Query (PRD §4.7) — the highest-risk
 * individual-data surface in the product (Rules §4.8). Submits a
 * plain-English question, which is parsed into one of
 * `contributor | velocity | cycle_time | inactivity | other`, translated
 * into a structured query against metrics aggregate tables (never
 * `raw_events`), and answered by the workspace's configured LLM provider.
 *
 * ConsentGuard is applied to every developer surfaced in the retrieved data
 * BEFORE the data is composed into the LLM prompt. Non-consented developers
 * are replaced with anonymous handles (`developer_a`, `developer_b`, ...) —
 * the LLM never sees their real name, and this redaction is irreversible
 * even if the question names that developer (Rules §4.8.2/§4.8.4).
 * `consent_decisions` records, per developer surfaced, whether their data
 * was shown by name or redacted.
 *
 * Manager/admin only. Growth-plan only — Starter/Free receive
 * `403 AI_FEATURE_NOT_IN_PLAN` with `details.upgrade_to: "growth"`.
 * Rate-limited to 10 requests/minute and 50/day per manager membership —
 * exceeding either returns `429 RATE_LIMITED`.
 *
 * @example contributor query
 * { "query": "Who contributed most to the payment module this month?" }
 *
 * @example response — mixed consent (one redacted, one named)
 * {
 *   "id": "a1b2c3d4-...",
 *   "query": "Who contributed most to the payment module this month?",
 *   "intent": "contributor",
 *   "answer": "developer_a led commit activity in the Payment Service this month with 42 commits, followed by Priya Shah with 31 commits.",
 *   "dataPoints": [
 *     { "developer": "developer_a", "total_commits": 42, "lines_added": 1820, "lines_removed": 410, "prs_merged": 6 },
 *     { "developer": "Priya Shah", "total_commits": 31, "lines_added": 1190, "lines_removed": 260, "prs_merged": 4 }
 *   ],
 *   "confidence": "high",
 *   "consent_decisions": {
 *     "8f3e2a10-...": { "decision": "aggregate_only", "handle": "developer_a" },
 *     "1a2b3c4d-...": { "decision": "full", "handle": null }
 *   },
 *   "created_at": "2026-06-13T09:00:00.000Z"
 * }
 *
 * @example query naming a non-consented developer — name is never echoed back (Rules §4.8.4)
 * { "query": "How many commits did Alex Chen make this week?" }
 *
 * @example response — redacted even though the manager named "Alex Chen"
 * {
 *   "id": "b2c3d4e5-...",
 *   "query": "How many commits did Alex Chen make this week?",
 *   "intent": "contributor",
 *   "answer": "developer_b made 12 commits this week.",
 *   "dataPoints": [
 *     { "developer": "developer_b", "total_commits": 12, "lines_added": 305, "lines_removed": 90, "prs_merged": 1 }
 *   ],
 *   "confidence": "high",
 *   "consent_decisions": {
 *     "9c8b7a6d-...": { "decision": "aggregate_only", "handle": "developer_b" }
 *   },
 *   "created_at": "2026-06-13T09:05:00.000Z"
 * }
 *
 * @example error — Starter/Free plan
 * {
 *   "error": {
 *     "code": "AI_FEATURE_NOT_IN_PLAN",
 *     "message": "Individual-level AI insights require the Growth plan.",
 *     "details": { "scope": "nl_query", "upgrade_to": "growth" },
 *     "correlationId": "..."
 *   }
 * }
 *
 * @example error — rate limited
 * {
 *   "error": {
 *     "code": "RATE_LIMITED",
 *     "message": "Rate limit exceeded. Please try again later.",
 *     "details": { "limit": 10, "windowSeconds": 60, "retryAfterSeconds": 42 },
 *     "correlationId": "..."
 *   }
 * }
 */
export async function submitNlQuery(req: Request, res: Response, service: NlQueryService): Promise<void> {
  const { workspaceId } = WorkspaceIdParam.parse(req.params);
  assertManagerOrAdmin(req);

  const body = SubmitNlQueryBodySchema.parse(req.body);

  const result = await service.submit({
    workspaceId: workspaceId as WorkspaceId,
    viewer: {
      membershipId: req.activeMembership.membershipId,
      userId:       req.user.userId,
      role:         req.activeMembership.role,
      workspaceId:  workspaceId as WorkspaceId,
    },
    actorUserId: req.user.userId as UserId,
    query: body.query,
  });

  res.status(200).json(result);
}

// ---------------------------------------------------------------------------
// GET /workspaces/:wsId/nl-query/history
// ---------------------------------------------------------------------------

/**
 * @openapi GET /api/v1/workspaces/{workspaceId}/nl-query/history
 * Lists the calling manager's own NL query history (PRD §4.7/Plan §12.5),
 * newest first. Each entry's `consent_decisions` and `dataPoints` reflect
 * the state at the time the query was submitted — redacted developer names
 * are NOT re-resolved on read (the redaction recorded at write time is
 * permanent, Rules §4.8.4).
 *
 * Manager/admin only. A manager sees only their own history — there is no
 * workspace-wide NL query history view (Rules §4.8 — minimizing exposure of
 * this surface).
 *
 * @example
 * GET /api/v1/workspaces/ws-uuid/nl-query/history?page_size=20
 *
 * @example response
 * {
 *   "items": [
 *     {
 *       "id": "a1b2c3d4-...",
 *       "query": "Who contributed most to the payment module this month?",
 *       "intent": "contributor",
 *       "answer": "developer_a led commit activity in the Payment Service this month with 42 commits.",
 *       "dataPoints": [ { "developer": "developer_a", "total_commits": 42 } ],
 *       "confidence": "high",
 *       "consent_decisions": { "8f3e2a10-...": { "decision": "aggregate_only", "handle": "developer_a" } },
 *       "created_at": "2026-06-13T09:00:00.000Z"
 *     }
 *   ],
 *   "next_cursor": null
 * }
 */
export async function listNlQueryHistory(req: Request, res: Response, service: NlQueryService): Promise<void> {
  const { workspaceId } = WorkspaceIdParam.parse(req.params);
  assertManagerOrAdmin(req);

  const query = ListNlQueryHistoryQuerySchema.parse(req.query);

  const result = await service.listHistory(
    workspaceId as WorkspaceId,
    req.activeMembership.membershipId,
    query.page_size,
    query.cursor ?? null,
  );

  res.status(200).json({ items: result.items, next_cursor: result.nextCursor });
}

// ---------------------------------------------------------------------------
// Error handler
// ---------------------------------------------------------------------------

export function nlQueryErrorHandler(err: unknown, req: Request, res: Response): void {
  const cid = (req.headers?.['x-correlation-id'] as string) ?? 'unknown';
  if (err instanceof AppError) { res.status(err.status).json(buildErrorEnvelope(err, cid)); return; }
  if (err instanceof z.ZodError) { res.status(400).json(buildErrorEnvelope(new AppError('VALIDATION_ERROR', { issues: err.issues }), cid)); return; }
  res.status(500).json(buildErrorEnvelope(new AppError('INTERNAL_ERROR'), cid));
}
