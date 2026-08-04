/**
 * Anomaly controller — route handlers for PRD Module 8.5 + 8.1 self-view.
 *
 * Route map (all under /api/v1, RBAC enforced by route middleware, not shown here):
 *   GET   /workspaces/:wsId/anomalies                              list   (admin + manager)
 *   GET   /workspaces/:wsId/anomalies/:id                          detail (admin + manager)
 *   POST  /workspaces/:wsId/anomalies/:id/acknowledge              ack    (admin + manager)
 *   GET   /workspaces/:wsId/anomaly-rules                           read   (admin only)
 *   PATCH /workspaces/:wsId/anomaly-rules                           update (admin only)
 *   GET   /workspaces/:wsId/memberships/:membershipId/anomalies     self-view (developer, own membership only — PRD §8.1/§9)
 *
 * Consent projection (Rules §4.2/§4.3): AnomalyService.list/getDetail return
 * raw rows + an aggregate-only marker per row. THIS controller performs the
 * actual redaction — nulling subject_id/subject_name and setting
 * is_aggregate_only=true — because the name-resolution step (looking up a
 * developer's display name) is a presentation concern, not a service
 * concern, mirroring the insights module's read-projection split.
 *
 * Self-view (listMyAnomalies): NOT consent-gated — "a developer can ONLY
 * see their own data" (Rules §4.2.1) is enforced here by rejecting any
 * request where the path :membershipId does not equal the caller's own
 * membership with FORBIDDEN_ROLE, before the service is ever invoked.
 *
 * Module 8.4 project anomalies (project_inactivity / project_concentration_risk
 * / project_contributor_drop) reuse this SAME list/detail/acknowledge
 * surface — subject_type='project' rows are never consent-gated on their
 * own subject_id (a project has no consent state), EXCEPT
 * project_concentration_risk, whose `detail.membership_id` names a SEPARATE
 * developer subject. That field is redacted independently of the row's own
 * is_aggregate_only when the concentrated developer lacks metrics_consent
 * (PRD §4.4 naming pattern, applied to anomalies per the §8.4 task spec).
 *
 * Rules §8.3.1 — every request validated with Zod at this boundary.
 */

import { z }                            from 'zod';
import { AppError, buildErrorEnvelope } from '../../shared/errors/codes.js';
import type { Request, Response }       from '../http/types.js';
import type { AnomalyService }          from './anomaly.service.js';
import type { ConsentGuard }            from '../consent/consent.guard.js';
import type { WorkspaceId, UserId, MembershipId } from '../../shared/types/branded.js';
import { toMembershipId }               from '../../shared/types/branded.js';
import {
  ListAnomaliesQuerySchema,
  ListMyAnomaliesQuerySchema,
  UpdateAnomalyRulesBodySchema,
} from './anomaly.schemas.js';

const WorkspaceIdParam = z.object({ workspaceId: z.string().uuid() });
const AnomalyIdParam   = z.object({ workspaceId: z.string().uuid(), anomalyId: z.string().uuid() });
const MembershipAnomaliesParam = z.object({ workspaceId: z.string().uuid(), membershipId: z.string().uuid() });

/** Resolves a developer membership's display name — injected so the controller stays free of direct repository access (Rules §7.6). */
export interface DeveloperNameResolver {
  resolveName(workspaceId: WorkspaceId, membershipId: MembershipId): Promise<string | null>;
  resolveProjectName(workspaceId: WorkspaceId, projectId: string): Promise<string | null>;
  /** Resolves a pull request's title for display (Module 8.3) — not consent-gated (Rules §5.7.1: a PR title is metadata, not source code). */
  resolvePrTitle(workspaceId: WorkspaceId, prId: string): Promise<string | null>;
}

function buildViewer(req: Request): { membershipId: MembershipId; userId: string; role: 'admin' | 'manager' | 'developer'; workspaceId: WorkspaceId } {
  const user = req.user as unknown as { userId: string; role: 'admin' | 'manager' | 'developer' };
  const membership = (req as unknown as { membership?: { id: MembershipId } }).membership;
  return {
    membershipId: membership?.id ?? toMembershipId('00000000-0000-0000-0000-000000000000'),
    userId:       user.userId,
    role:         user.role,
    workspaceId:  (req.params as { workspaceId: string }).workspaceId as WorkspaceId,
  };
}

// ---------------------------------------------------------------------------
// GET /workspaces/:wsId/anomalies
// ---------------------------------------------------------------------------

/**
 * @openapi GET /api/v1/workspaces/{workspaceId}/anomalies
 * Paginated anomaly log (PRD §8.5), newest first, filterable by severity/
 * type/subject/acknowledged/date range. Non-consented developer-subject
 * rows are returned ANONYMIZED (subject_id/subject_name null,
 * is_aggregate_only=true) — never omitted (PRD §8.5 explicit instruction).
 * RBAC: admin + manager.
 *
 * @example all open warning anomalies from the last 7 days
 * GET /api/v1/workspaces/ws-uuid/anomalies?severity=warning&acknowledged=false&from=2026-06-12T00:00:00.000Z&to=2026-06-19T00:00:00.000Z
 *
 * @example response — named (consented) developer anomaly + project anomaly
 * {
 *   "items": [
 *     {
 *       "id": "a1b2c3d4-...",
 *       "type": "force_push",
 *       "severity": "critical",
 *       "subject_type": "developer",
 *       "subject_id": "8f3e2a10-...",
 *       "subject_name": "Priya Shah",
 *       "is_aggregate_only": false,
 *       "detail": { "branch": "main", "commit_sha": "a1b2c3d" },
 *       "acknowledged": false,
 *       "acknowledged_by_user_id": null,
 *       "acknowledged_at": null,
 *       "detected_at": "2026-06-19T08:12:00.000Z",
 *       "created_at": "2026-06-19T08:12:01.000Z"
 *     },
 *     {
 *       "id": "c3d4e5f6-...",
 *       "type": "project_concentration_risk",
 *       "severity": "warning",
 *       "subject_type": "project",
 *       "subject_id": "proj-uuid",
 *       "subject_name": "Billing Service",
 *       "is_aggregate_only": false,
 *       "detail": {
 *         "membership_id": "8f3e2a10-...",
 *         "concentration_pct": 87.0,
 *         "window_start": "2026-06-13",
 *         "window_end": "2026-06-19",
 *         "total_commits": 23
 *       },
 *       "acknowledged": false,
 *       "acknowledged_by_user_id": null,
 *       "acknowledged_at": null,
 *       "detected_at": "2026-06-18T06:00:00.000Z",
 *       "created_at": "2026-06-18T06:00:01.000Z"
 *     }
 *   ],
 *   "next_cursor": null
 * }
 *
 * @example response — project_concentration_risk, concentrated developer NON-consented — detail.membership_id redacted (PRD §4.4 naming pattern, applied to anomalies)
 * {
 *   "items": [
 *     {
 *       "id": "d4e5f6a7-...",
 *       "type": "project_concentration_risk",
 *       "severity": "warning",
 *       "subject_type": "project",
 *       "subject_id": "proj-uuid",
 *       "subject_name": "Billing Service",
 *       "is_aggregate_only": false,
 *       "detail": { "concentration_pct": 87.0, "window_start": "2026-06-13", "window_end": "2026-06-19", "total_commits": 23 },
 *       "acknowledged": false,
 *       "acknowledged_by_user_id": null,
 *       "acknowledged_at": null,
 *       "detected_at": "2026-06-18T06:00:00.000Z",
 *       "created_at": "2026-06-18T06:00:01.000Z"
 *     }
 *   ],
 *   "next_cursor": null
 * }
 *
 * @example response — project_inactivity (PRD §8.4)
 * {
 *   "items": [
 *     {
 *       "id": "e5f6a7b8-...",
 *       "type": "project_inactivity",
 *       "severity": "warning",
 *       "subject_type": "project",
 *       "subject_id": "proj-uuid",
 *       "subject_name": "Mobile App",
 *       "is_aggregate_only": false,
 *       "detail": { "consecutive_working_days": 4, "last_active_date": "2026-06-13" },
 *       "acknowledged": false,
 *       "acknowledged_by_user_id": null,
 *       "acknowledged_at": null,
 *       "detected_at": "2026-06-19T06:00:00.000Z",
 *       "created_at": "2026-06-19T06:00:01.000Z"
 *     }
 *   ],
 *   "next_cursor": null
 * }
 *
 * @example response — project_contributor_drop (PRD §8.4)
 * {
 *   "items": [
 *     {
 *       "id": "f6a7b8c9-...",
 *       "type": "project_contributor_drop",
 *       "severity": "warning",
 *       "subject_type": "project",
 *       "subject_id": "proj-uuid",
 *       "subject_name": "Billing Service",
 *       "is_aggregate_only": false,
 *       "detail": {
 *         "current_active_contributors": 1,
 *         "prior_active_contributors": 4,
 *         "drop_pct": 75.0,
 *         "current_window_start": "2026-06-13", "current_window_end": "2026-06-19",
 *         "prior_window_start": "2026-06-06", "prior_window_end": "2026-06-12"
 *       },
 *       "acknowledged": false,
 *       "acknowledged_by_user_id": null,
 *       "acknowledged_at": null,
 *       "detected_at": "2026-06-19T06:00:00.000Z",
 *       "created_at": "2026-06-19T06:00:01.000Z"
 *     }
 *   ],
 *   "next_cursor": null
 * }
 *
 * @example response — non-consented developer anomaly, anonymized
 * {
 *   "items": [
 *     {
 *       "id": "b2c3d4e5-...",
 *       "type": "inactivity",
 *       "severity": "warning",
 *       "subject_type": "developer",
 *       "subject_id": null,
 *       "subject_name": null,
 *       "is_aggregate_only": true,
 *       "detail": { "inactive_working_days": 2 },
 *       "acknowledged": false,
 *       "acknowledged_by_user_id": null,
 *       "acknowledged_at": null,
 *       "detected_at": "2026-06-19T06:00:00.000Z",
 *       "created_at": "2026-06-19T06:00:01.000Z"
 *     }
 *   ],
 *   "next_cursor": null
 * }
 */
export async function listAnomalies(
  req: Request,
  res: Response,
  service: AnomalyService,
  nameResolver: DeveloperNameResolver,
  consentGuard: ConsentGuard,
): Promise<void> {
  const { workspaceId } = WorkspaceIdParam.parse(req.params);
  const query           = ListAnomaliesQuerySchema.parse(req.query);
  const viewer          = buildViewer(req);

  const { items, aggregateOnlyIds } = await service.list(viewer, workspaceId as WorkspaceId, {
    severity:     query.severity,
    type:         query.type,
    subjectType:  query.subject_type,
    subjectId:    query.subject_id,
    acknowledged: query.acknowledged,
    fromDate:     query.from,
    toDate:       query.to,
    cursor:       query.cursor,
    pageSize:     query.page_size,
  });

  const projected = await Promise.all(items.map((row) => projectAnomaly(row, aggregateOnlyIds.has(row.id), workspaceId as WorkspaceId, nameResolver, viewer, consentGuard)));
  const nextCursor = items.length === query.page_size ? items[items.length - 1]!.id : null;

  res.status(200).json({ items: projected, next_cursor: nextCursor });
}

// ---------------------------------------------------------------------------
// GET /workspaces/:wsId/anomalies/:id
// ---------------------------------------------------------------------------

/**
 * @openapi GET /api/v1/workspaces/{workspaceId}/anomalies/{anomalyId}
 * Full anomaly detail, same consent rules as the list endpoint. RBAC:
 * admin + manager.
 *
 * @example
 * GET /api/v1/workspaces/ws-uuid/anomalies/a1b2c3d4-...
 *
 * @example response
 * {
 *   "id": "a1b2c3d4-...",
 *   "type": "pr_merged_without_review",
 *   "severity": "critical",
 *   "subject_type": "project",
 *   "subject_id": "proj-uuid",
 *   "subject_name": "Billing Service",
 *   "is_aggregate_only": false,
 *   "detail": { "pr_id": "c1d2e3f4-...", "title": "Add billing webhook" },
 *   "acknowledged": false,
 *   "acknowledged_by_user_id": null,
 *   "acknowledged_at": null,
 *   "detected_at": "2026-06-19T08:12:00.000Z",
 *   "created_at": "2026-06-19T08:12:01.000Z"
 * }
 */
export async function getAnomalyDetail(
  req: Request,
  res: Response,
  service: AnomalyService,
  nameResolver: DeveloperNameResolver,
  consentGuard: ConsentGuard,
): Promise<void> {
  const { workspaceId, anomalyId } = AnomalyIdParam.parse(req.params);
  const viewer                     = buildViewer(req);

  const { anomaly, isAggregateOnly } = await service.getDetail(viewer, workspaceId as WorkspaceId, anomalyId);
  const projected = await projectAnomaly(anomaly, isAggregateOnly, workspaceId as WorkspaceId, nameResolver, viewer, consentGuard);

  res.status(200).json(projected);
}

// ---------------------------------------------------------------------------
// POST /workspaces/:wsId/anomalies/:id/acknowledge
// ---------------------------------------------------------------------------

/**
 * @openapi POST /api/v1/workspaces/{workspaceId}/anomalies/{anomalyId}/acknowledge
 * Acknowledges an anomaly — excludes it from subsequent daily report
 * risk_flags composition (acknowledgment-based deduplication, PRD §8.5).
 * Writes audit_log in the same transaction (Rules §4.7.1). RBAC: admin + manager.
 *
 * @example
 * POST /api/v1/workspaces/ws-uuid/anomalies/a1b2c3d4-.../acknowledge
 *
 * @example response
 * {
 *   "id": "a1b2c3d4-...",
 *   "acknowledged": true,
 *   "acknowledged_by_user_id": "5f6a7b8c-...",
 *   "acknowledged_at": "2026-06-19T09:00:00.000Z"
 * }
 *
 * @example error response — already acknowledged
 * {
 *   "error": {
 *     "code": "ANOMALY_ALREADY_ACKNOWLEDGED",
 *     "message": "This anomaly has already been acknowledged.",
 *     "details": { "anomalyId": "a1b2c3d4-..." },
 *     "correlationId": "..."
 *   }
 * }
 */
export async function acknowledgeAnomaly(req: Request, res: Response, service: AnomalyService): Promise<void> {
  const { workspaceId, anomalyId } = AnomalyIdParam.parse(req.params);
  const actorUserId                = req.user.userId as UserId;

  const row = await service.acknowledge(workspaceId as WorkspaceId, anomalyId, actorUserId);

  res.status(200).json({
    id:                      row.id,
    acknowledged:            true,
    acknowledged_by_user_id: row.acknowledged_by_user_id,
    acknowledged_at:         row.acknowledged_at?.toISOString() ?? null,
  });
}

// ---------------------------------------------------------------------------
// GET /workspaces/:wsId/memberships/:membershipId/anomalies — self-view (PRD §8.1/§9)
// ---------------------------------------------------------------------------

/**
 * @openapi GET /api/v1/workspaces/{workspaceId}/memberships/{membershipId}/anomalies
 * Developer's own anomaly log (Module 9 personal view, PRD §8.1). A
 * developer can ONLY see anomalies about themselves — the caller's own
 * membership ID must match the path :membershipId, enforced here with
 * `403 FORBIDDEN_ROLE` (Rules §4.2.1, consent enforcement master flow:
 * "DEVELOPER → Can ONLY see their own data"). No ConsentGuard call: this is
 * an access-boundary check, not a consent decision — a developer always
 * sees their own anomalies in full, regardless of their own consent state.
 * RBAC: developer (own membership only). Admin/manager use
 * GET /workspaces/{workspaceId}/anomalies?subject_id=... instead.
 *
 * @example
 * GET /api/v1/workspaces/ws-uuid/memberships/8f3e2a10-.../anomalies?severity=warning&page_size=20
 *
 * @example response
 * {
 *   "items": [
 *     {
 *       "id": "a1b2c3d4-...",
 *       "type": "inactivity",
 *       "severity": "warning",
 *       "detail": { "consecutive_days": 2, "last_active_date": "2026-06-17" },
 *       "acknowledged": false,
 *       "detected_at": "2026-06-19T18:30:00Z",
 *       "created_at": "2026-06-19T18:30:01Z"
 *     }
 *   ],
 *   "next_cursor": null
 * }
 *
 * @example error response — viewing another developer's anomalies
 * {
 *   "error": {
 *     "code": "FORBIDDEN_ROLE",
 *     "message": "Your role does not permit this action.",
 *     "details": {},
 *     "correlationId": "..."
 *   }
 * }
 */
export async function listMyAnomalies(req: Request, res: Response, service: AnomalyService): Promise<void> {
  const { workspaceId, membershipId } = MembershipAnomaliesParam.parse(req.params);
  const query = ListMyAnomaliesQuerySchema.parse(req.query);

  const callerMembershipId = (req as unknown as { membership?: { id: MembershipId } }).membership?.id;
  if (!callerMembershipId || callerMembershipId !== toMembershipId(membershipId)) {
    throw new AppError('FORBIDDEN_ROLE', { reason: 'Developers may only view their own anomalies.' });
  }

  const { items } = await service.listMine(workspaceId as WorkspaceId, toMembershipId(membershipId), {
    severity:     query.severity,
    type:         query.type,
    acknowledged: query.acknowledged,
    fromDate:     query.from,
    toDate:       query.to,
    cursor:       query.cursor,
    pageSize:     query.page_size,
  });

  const nextCursor = items.length === query.page_size ? items[items.length - 1]!.id : null;

  res.status(200).json({
    items: items.map((row) => ({
      id:           row.id,
      type:         row.type,
      severity:     row.severity,
      detail:       row.detail,
      acknowledged: row.acknowledged,
      detected_at:  row.detected_at.toISOString(),
      created_at:   row.created_at.toISOString(),
    })),
    next_cursor: nextCursor,
  });
}

// ---------------------------------------------------------------------------
// GET /workspaces/:wsId/anomaly-rules
// ---------------------------------------------------------------------------

/**
 * @openapi GET /api/v1/workspaces/{workspaceId}/anomaly-rules
 * Reads the workspace's current anomaly-detection thresholds. RBAC: admin only.
 *
 * @example
 * GET /api/v1/workspaces/ws-uuid/anomaly-rules
 *
 * @example response
 * {
 *   "inactivity_days": 2,
 *   "pr_stale_hours": 72,
 *   "large_diff_multiplier": 10.0,
 *   "immediate_alert_types": ["force_push", "pr_merged_without_review"],
 *   "updated_at": "2026-06-01T00:00:00.000Z"
 * }
 */
export async function getAnomalyRules(req: Request, res: Response, service: AnomalyService): Promise<void> {
  const { workspaceId } = WorkspaceIdParam.parse(req.params);

  const rules = await service.getRules(workspaceId as WorkspaceId);

  res.status(200).json({
    inactivity_days:       rules.inactivity_days,
    pr_stale_hours:        rules.pr_stale_hours,
    large_diff_multiplier: Number(rules.large_diff_multiplier),
    immediate_alert_types: rules.immediate_alert_types,
    updated_at:            rules.updated_at.toISOString(),
  });
}

// ---------------------------------------------------------------------------
// PATCH /workspaces/:wsId/anomaly-rules
// ---------------------------------------------------------------------------

/**
 * @openapi PATCH /api/v1/workspaces/{workspaceId}/anomaly-rules
 * Updates one or more anomaly-detection thresholds. Writes audit_log in the
 * same transaction as the update (Rules §4.7.1). RBAC: admin only.
 *
 * @example promote large_diff to immediate routing, tighten stale threshold
 * { "pr_stale_hours": 48, "immediate_alert_types": ["force_push", "pr_merged_without_review", "large_diff"] }
 *
 * @example response
 * {
 *   "inactivity_days": 2,
 *   "pr_stale_hours": 48,
 *   "large_diff_multiplier": 10.0,
 *   "immediate_alert_types": ["force_push", "pr_merged_without_review", "large_diff"],
 *   "updated_at": "2026-06-19T10:00:00.000Z"
 * }
 */
export async function updateAnomalyRules(req: Request, res: Response, service: AnomalyService): Promise<void> {
  const { workspaceId } = WorkspaceIdParam.parse(req.params);
  const body            = UpdateAnomalyRulesBodySchema.parse(req.body);
  const actorUserId     = req.user.userId as UserId;

  const rules = await service.updateRules(workspaceId as WorkspaceId, actorUserId, {
    inactivityDays:      body.inactivity_days,
    prStaleHours:        body.pr_stale_hours,
    largeDiffMultiplier: body.large_diff_multiplier,
    immediateAlertTypes: body.immediate_alert_types,
  });

  res.status(200).json({
    inactivity_days:       rules.inactivity_days,
    pr_stale_hours:        rules.pr_stale_hours,
    large_diff_multiplier: Number(rules.large_diff_multiplier),
    immediate_alert_types: rules.immediate_alert_types,
    updated_at:            rules.updated_at.toISOString(),
  });
}

// ---------------------------------------------------------------------------
// Shared projection helper
// ---------------------------------------------------------------------------

async function projectAnomaly(
  row: Awaited<ReturnType<AnomalyService['list']>>['items'][number],
  isAggregateOnly: boolean,
  workspaceId: WorkspaceId,
  nameResolver: DeveloperNameResolver,
  viewer: { membershipId: MembershipId; userId: string; role: 'admin' | 'manager' | 'developer'; workspaceId: WorkspaceId },
  consentGuard: ConsentGuard,
) {
  let subjectName: string | null = null;
  let subjectId: string | null   = row.subject_id;

  if (row.subject_type === 'project') {
    subjectName = await nameResolver.resolveProjectName(workspaceId, row.subject_id);
  } else if (row.subject_type === 'workspace') {
    subjectName = 'Workspace';
  } else if (row.subject_type === 'pull_request') {
    // Module 8.3 — PR title is metadata, not source code (Rules §5.7.1);
    // never consent-gated on its own. The PR's AUTHOR (detail.author_membership_id)
    // is a separate consent concern, handled below alongside
    // project_concentration_risk's detail.membership_id redaction.
    subjectName = await nameResolver.resolvePrTitle(workspaceId, row.subject_id);
  } else if (row.subject_type === 'developer' && !isAggregateOnly) {
    subjectName = await nameResolver.resolveName(workspaceId, toMembershipId(row.subject_id));
  } else if (row.subject_type === 'developer' && isAggregateOnly) {
    subjectId = null; // Rules §4.3 — never leak subject_id for aggregate-only rows
  }

  // Module 8.4 project_concentration_risk (detail.membership_id) and
  // Module 8.3 pr_stale/pr_complex/pr_merged_without_review/pr_closed_no_merge
  // (detail.author_membership_id) each carry a SEPARATE consent concern:
  // they name a developer who is NOT the anomaly's own subject (the
  // project or PR, neither of which has a consent state). Redact whichever
  // key is present when that developer lacks metrics_consent (Rules
  // §4.2/§4.3, PRD §4.4 naming pattern) — independent of `isAggregateOnly`.
  let detail = row.detail;
  const detailDeveloperKey = detail && typeof detail.membership_id === 'string'
    ? 'membership_id' as const
    : detail && typeof detail.author_membership_id === 'string'
      ? 'author_membership_id' as const
      : null;

  if (detail && detailDeveloperKey) {
    const namedMembershipId = toMembershipId(detail[detailDeveloperKey] as string);
    const decision = await consentGuard.assertCanView(viewer, namedMembershipId, 'metrics')
      .then((checked) => checked.decision)
      .catch((err) => {
        if (err instanceof AppError && (err.code === 'CONSENT_NOT_GRANTED' || err.code === 'TRACKING_PAUSED')) {
          return 'aggregate_only' as const;
        }
        throw err;
      });
    if (decision !== 'full') {
      const rest = { ...detail };
      delete rest[detailDeveloperKey];
      detail = rest;
    }
  }

  return {
    id:                      row.id,
    type:                    row.type,
    severity:                row.severity,
    subject_type:            row.subject_type,
    subject_id:              subjectId,
    subject_name:            subjectName,
    is_aggregate_only:       isAggregateOnly,
    detail,
    acknowledged:            row.acknowledged,
    acknowledged_by_user_id: row.acknowledged_by_user_id,
    acknowledged_at:         row.acknowledged_at?.toISOString() ?? null,
    detected_at:             row.detected_at.toISOString(),
    created_at:              row.created_at.toISOString(),
  };
}

// ---------------------------------------------------------------------------
// Error handler
// ---------------------------------------------------------------------------

export function anomalyErrorHandler(err: unknown, req: Request, res: Response): void {
  const cid = (req.headers?.['x-correlation-id'] as string) ?? 'unknown';
  if (err instanceof AppError) { res.status(err.status).json(buildErrorEnvelope(err, cid)); return; }
  if (err instanceof z.ZodError) { res.status(400).json(buildErrorEnvelope(new AppError('VALIDATION_ERROR', { issues: err.issues }), cid)); return; }
  res.status(500).json(buildErrorEnvelope(new AppError('INTERNAL_ERROR'), cid));
}
