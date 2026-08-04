/**
 * Forecasts controller — route handlers for PRD Module 4.6 Forecasting
 * (migration 0030).
 *
 * Route map (all under /api/v1, manager/admin only — RBAC enforced by route
 * middleware, not shown here):
 *   GET /workspaces/:wsId/forecasts   list
 *
 * `forecasts` is a current-value table — this endpoint always returns the
 * latest weekly forecast per (kind, subject_type, subject_id), overwritten
 * in place by the ai.forecast repeatable job (Rules §5.2.5).
 *
 * No ConsentGuard call here — `inactivity` forecasts already carry a
 * consent-resolved `subjectLabel` ("a team member" or the developer's real
 * name) baked into `result` at compute time by ForecastingService
 * (Rules §4.2.1).
 *
 * Plan gating (PRD §12.1): forecasting is Growth-plan only, for ALL kinds.
 * Starter/Free workspaces get `200 { items: [], plan_eligible: false }` —
 * never a 403 — so the dashboard can render an upgrade prompt.
 *
 * Rules §8.3.1 — every request validated with Zod at this boundary.
 */

import { z }                            from 'zod';
import { AppError, buildErrorEnvelope } from '../../shared/errors/codes.js';
import type { Request, Response }       from '../http/types.js';
import type { ForecastsService }         from './forecasts.service.js';
import type { WorkspaceId }              from '../../shared/types/branded.js';
import { ListForecastsQuerySchema }      from './forecasts.schemas.js';

const WorkspaceIdParam = z.object({ workspaceId: z.string().uuid() });

// ---------------------------------------------------------------------------
// GET /workspaces/:wsId/forecasts
// ---------------------------------------------------------------------------

/**
 * @openapi GET /api/v1/workspaces/{workspaceId}/forecasts
 * Lists the current forecast per subject (PRD §4.6). `forecasts` is a
 * current-value table — each (kind, subject_type, subject_id) row holds the
 * latest weekly recompute, overwriting prior values. Forecasting is
 * Growth-plan only: Starter/Free workspaces receive `plan_eligible: false`
 * and an empty `items` array.
 *
 * @example all pace forecasts
 * GET /api/v1/workspaces/ws-uuid/forecasts?kind=pace
 *
 * @example forecasts for one project
 * GET /api/v1/workspaces/ws-uuid/forecasts?subject_type=project&subject_id=proj-uuid
 *
 * @example response — Growth plan, mixed forecast kinds
 * {
 *   "items": [
 *     {
 *       "id": "a1b2c3d4-...",
 *       "kind": "pace",
 *       "subject_type": "project",
 *       "subject_id": "proj-uuid",
 *       "subject_name": "Billing Service",
 *       "result": {
 *         "kind": "pace",
 *         "subjectType": "project",
 *         "subjectId": "proj-uuid",
 *         "paceAssessment": "declining",
 *         "summary": "Billing Service velocity is declining based on a linear trend over the last 8 week(s).",
 *         "confidence": "medium"
 *       },
 *       "confidence": "medium",
 *       "computed_at": "2026-06-08T03:00:00.000Z"
 *     },
 *     {
 *       "id": "b2c3d4e5-...",
 *       "kind": "inactivity",
 *       "subject_type": "developer",
 *       "subject_id": "8f3e2a10-...",
 *       "subject_name": null,
 *       "result": {
 *         "kind": "inactivity",
 *         "subjectType": "developer",
 *         "subjectId": "8f3e2a10-...",
 *         "inactivity": { "hasInactivityRisk": true, "consecutiveDecliningWeeks": 2, "subjectLabel": "a team member" },
 *         "summary": "a team member's weekly commit activity has declined for 2 consecutive week(s).",
 *         "confidence": "medium"
 *       },
 *       "confidence": "medium",
 *       "computed_at": "2026-06-08T03:00:00.000Z"
 *     },
 *     {
 *       "id": "d4e5f6a7-...",
 *       "kind": "pr_backlog",
 *       "subject_type": "project",
 *       "subject_id": "proj-uuid",
 *       "subject_name": "Billing Service",
 *       "result": {
 *         "kind": "pr_backlog",
 *         "subjectType": "project",
 *         "subjectId": "proj-uuid",
 *         "prBacklog": { "hasGrowingBacklog": true, "consecutiveWeeks": 3 },
 *         "summary": "Billing Service has had more PRs opened than merged for 3 consecutive week(s).",
 *         "confidence": "medium"
 *       },
 *       "confidence": "medium",
 *       "computed_at": "2026-06-08T03:00:00.000Z"
 *     }
 *   ],
 *   "plan_eligible": true
 * }
 *
 * @example response — Starter/Free plan (PRD §12.1)
 * {
 *   "items": [],
 *   "plan_eligible": false
 * }
 */
export async function listForecasts(req: Request, res: Response, service: ForecastsService): Promise<void> {
  const { workspaceId } = WorkspaceIdParam.parse(req.params);
  const query           = ListForecastsQuerySchema.parse(req.query);

  const result = await service.list(workspaceId as WorkspaceId, {
    kind:        query.kind,
    subjectType: query.subject_type,
    subjectId:   query.subject_id,
  });

  res.status(200).json({ items: result.items, plan_eligible: result.planEligible });
}

// ---------------------------------------------------------------------------
// Error handler
// ---------------------------------------------------------------------------

export function forecastsErrorHandler(err: unknown, req: Request, res: Response): void {
  const cid = (req.headers?.['x-correlation-id'] as string) ?? 'unknown';
  if (err instanceof AppError) { res.status(err.status).json(buildErrorEnvelope(err, cid)); return; }
  if (err instanceof z.ZodError) { res.status(400).json(buildErrorEnvelope(new AppError('VALIDATION_ERROR', { issues: err.issues }), cid)); return; }
  res.status(500).json(buildErrorEnvelope(new AppError('INTERNAL_ERROR'), cid));
}
