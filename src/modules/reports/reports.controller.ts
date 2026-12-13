/**
 * reports.controller.ts — Read API for Module 13.1 Report History.
 *
 * Route map (all under /api/v1):
 *   GET /workspaces/:workspaceId/reports           listReports     (admin, manager)
 *   GET /workspaces/:workspaceId/reports/:reportId getReportDetail (admin, manager)
 *
 * RBAC: admin and manager only (PRD §13.1 — developer personal card is
 * served via Module 9, not this endpoint).
 *
 * Consent (Rules §4): individual `per_member` sections were frozen at
 * generation time. The controller passes `pseudonymise` from the workspace
 * flags to the service so it can apply the name-redaction transform at read
 * time when `workspace_flags.pseudonymise_names = true` (Rules §4.10.3).
 *
 * Rules §8.1.4: cursor-paginated list, max page size 100.
 */

import { z }                          from 'zod';
import { AppError }                   from '../../shared/errors/codes.js';
import type { Request, Response }     from '../http/types.js';
import type { ReportsService }        from './reports.service.js';
import type { ReportId }              from './reports.repository.js';
import { ReportsListQuerySchema }     from './reports.schemas.js';
import type { ReportsListResponse }   from './reports.schemas.js';
import type { WorkspaceId, UserId }   from '../../shared/types/branded.js';

/** Workspace context set by auth middleware — subset of WorkspaceRow. */
interface WorkspaceCtx {
  id:                string;
  retention_months:  number;
}
/** WorkspaceFlags context set by auth middleware. */
interface WorkspaceFlagsCtx {
  pseudonymise_names: boolean;
}
/** Viewer context set by auth middleware. */
interface ViewerCtx {
  userId: string;
  role:   'admin' | 'manager' | 'developer';
}

const WorkspaceIdParam = z.object({ workspaceId: z.string().uuid() });
const ReportIdParam    = z.object({ workspaceId: z.string().uuid(), reportId: z.string().uuid() });

/** Opaque pagination cursor: base64url(JSON({ periodDate })). */
function encodeCursor(periodDate: string): string {
  return Buffer.from(JSON.stringify({ periodDate }), 'utf8').toString('base64url');
}

function decodeCursor(cursor: string): { periodDate: string } | null {
  try {
    const parsed = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as { periodDate?: string };
    if (!parsed.periodDate || !/^\d{4}-\d{2}-\d{2}$/.test(parsed.periodDate)) return null;
    return { periodDate: parsed.periodDate };
  } catch {
    return null;
  }
}

/**
 * @openapi GET /api/v1/workspaces/{workspaceId}/reports
 *
 * Lists daily/weekly reports for a workspace, newest period_date first.
 *
 * @example request
 * GET /api/v1/workspaces/ws-uuid/reports?type=daily&from=2026-06-01&to=2026-06-13&page_size=20
 *
 * @example response 200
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
 *       "skipReason": null
 *     },
 *     {
 *       "id": "1a2b3c4d-5e6f-4a1b-8c2d-3e4f5a6b7c8d",
 *       "workspaceId": "ws-uuid",
 *       "type": "daily",
 *       "periodDate": "2026-06-15",
 *       "status": "delivered",
 *       "error": null,
 *       "retryCount": 0,
 *       "generatedAt": "2026-06-16T03:30:12.000Z",
 *       "createdAt": "2026-06-16T03:30:00.000Z",
 *       "coveredDates": ["2026-06-13", "2026-06-14", "2026-06-15"],
 *       "metadata": { "holiday": false, "holidayReason": null, "leave": [] },
 *       "skipReason": null
 *     }
 *   ],
 *   "nextCursor": null
 * }
 *
 * @example response 404 WORKSPACE_NOT_FOUND
 * { "error": { "code": "WORKSPACE_NOT_FOUND", "message": "Workspace not found.", "details": {}, "correlationId": "..." } }
 */
export async function listReports(req: Request, res: Response, service: ReportsService): Promise<void> {
  const { workspaceId } = WorkspaceIdParam.parse(req.params);

  // RBAC: admin and manager only (PRD §13.1).
  const viewer = (req as unknown as { viewer: ViewerCtx }).viewer;
  if (!viewer || (viewer.role !== 'admin' && viewer.role !== 'manager')) {
    throw new AppError('FORBIDDEN_ROLE', { reason: 'admin or manager role required' });
  }

  const query = ReportsListQuerySchema.parse(req.query);

  const cursor = query.cursor ? decodeCursor(query.cursor) : null;
  if (query.cursor && !cursor) throw new AppError('VALIDATION_ERROR', { field: 'cursor' });

  const workspace = (req as unknown as { workspace: WorkspaceCtx }).workspace;
  const retentionMonths = workspace?.retention_months ?? 12;

  const { items, hasMore, last } = await service.listReports(
    workspaceId as WorkspaceId, query, cursor?.periodDate, retentionMonths,
  );

  const response: ReportsListResponse = {
    workspaceId,
    items,
    nextCursor: hasMore && last ? encodeCursor(last.period_date) : null,
  };
  res.status(200).json(response);
}

/**
 * @openapi GET /api/v1/workspaces/{workspaceId}/reports/{reportId}
 *
 * Returns the full report payload including all sections.
 *
 * @example request
 * GET /api/v1/workspaces/ws-uuid/reports/8f14e2a1-2b3c-4d5e-9f0a-1b2c3d4e5f6a
 *
 * @example response 200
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
 *   "coveredDates": ["2026-06-13"],
 *   "metadata": { "holiday": false, "holidayReason": null, "leave": [] },
 *   "skipReason": null,
 *   "sections": [
 *     {
 *       "sectionKey": "header",
 *       "ordinal": 0,
 *       "payload": {
 *         "workspaceName": "Acme Corp",
 *         "periodDate": "2026-06-13",
 *         "date": "2026-06-13",
 *         "timezone": "Asia/Calcutta",
 *         "generatedAt": "2026-06-14T03:30:12.000Z",
 *         "activeMemberCount": 3,
 *         "totalCommits": 14,
 *         "totalLinesChanged": 632
 *       }
 *     },
 *     {
 *       "sectionKey": "per_member",
 *       "ordinal": 1,
 *       "payload": {
 *         "membershipId": "8b1f1c2e-3a4b-4c5d-9e0f-1a2b3c4d5e6f",
 *         "fullName": "Asha Verma",
 *         "score": 78.5,
 *         "scoreBreakdown": { "consistency": 82, "depth": 70, "messageQuality": 88, "reviewParticipation": 65, "spread": 79 },
 *         "totalCommits": 6,
 *         "linesAdded": 240,
 *         "linesRemoved": 58,
 *         "filesTouched": 11,
 *         "projectsTouched": 2,
 *         "prsOpened": 1,
 *         "prsMerged": 1,
 *         "reviewsSubmitted": 2,
 *         "activeWorkingWindow": { "firstCommitAt": "2026-06-13T03:12:00.000Z", "lastCommitAt": "2026-06-13T11:48:00.000Z" },
 *         "aiSummary": "Shipped the export pipeline fix and reviewed two PRs.",
 *         "flags": [],
 *         "onLeave": false
 *       }
 *     },
 *     {
 *       "sectionKey": "aggregate",
 *       "ordinal": 2,
 *       "payload": { "memberCount": 3, "label": "3 non-consented developers", "totalCommits": 14, "linesAdded": 512, "linesRemoved": 120, "prsOpened": 2, "prsMerged": 1 }
 *     },
 *     {
 *       "sectionKey": "project_summary",
 *       "ordinal": 3,
 *       "payload": { "projects": [ { "projectId": "9c2e1234-d1aa-4b3c-8e9f-0a1b2c3d4e5f", "name": "Billing Service", "totalCommits": 9, "totalLinesChanged": 410, "activeContributors": 3, "prsOpened": 2, "prsMerged": 1, "avgPrCycleTimeSeconds": 86400, "oldestOpenPrAgeDays": 4 } ] }
 *     },
 *     {
 *       "sectionKey": "highlight",
 *       "ordinal": 4,
 *       "payload": {
 *         "topProject": { "projectId": "9c2e1234-d1aa-4b3c-8e9f-0a1b2c3d4e5f", "name": "Billing Service", "body": "Billing Service led the day with 9 commits and 1 merged pull request." },
 *         "topContributor": { "membershipId": "8b1f1c2e-3a4b-4c5d-9e0f-1a2b3c4d5e6f", "fullName": "Asha Verma", "score": 78.5, "body": "Asha Verma led with a Commit Context Score of 78.5." }
 *       }
 *     },
 *     {
 *       "sectionKey": "risk_flags",
 *       "ordinal": 5,
 *       "payload": { "flags": [ { "subjectType": "project", "subjectName": "Billing Service", "severity": "warning", "body": "Open PR cycle time increased 40% week-over-week." } ] }
 *     }
 *   ]
 * }
 *
 * @example response 200 (Monday report rolling forward a held weekend, PRD §5.5)
 * {
 *   "id": "1a2b3c4d-5e6f-4a1b-8c2d-3e4f5a6b7c8d",
 *   "workspaceId": "ws-uuid",
 *   "type": "daily",
 *   "periodDate": "2026-06-15",
 *   "status": "delivered",
 *   "error": null,
 *   "retryCount": 0,
 *   "generatedAt": "2026-06-16T03:30:12.000Z",
 *   "createdAt": "2026-06-16T03:30:00.000Z",
 *   "coveredDates": ["2026-06-13", "2026-06-14", "2026-06-15"],
 *   "metadata": {
 *     "holiday": false,
 *     "holidayReason": null,
 *     "leave": [
 *       { "membershipId": "8b1f1c2e-3a4b-4c5d-9e0f-1a2b3c4d5e6f", "startDate": "2026-06-15", "endDate": "2026-06-16" }
 *     ]
 *   },
 *   "skipReason": null,
 *   "sections": [
 *     {
 *       "sectionKey": "header",
 *       "ordinal": 0,
 *       "payload": {
 *         "workspaceName": "Acme Corp",
 *         "periodDate": "2026-06-15",
 *         "date": "2026-06-15",
 *         "timezone": "Asia/Calcutta",
 *         "generatedAt": "2026-06-16T03:30:12.000Z",
 *         "activeMemberCount": 2,
 *         "totalCommits": 9,
 *         "totalLinesChanged": 301
 *       }
 *     }
 *   ]
 * }
 *
 * @example response 200 (skipped — Free-plan workspace, daily reports are Starter/Growth only, PRD §5.2/§12.1)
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
 *   "skipReason": "plan_not_eligible",
 *   "sections": []
 * }
 *
 * @example response 404 REPORT_NOT_FOUND
 * { "error": { "code": "REPORT_NOT_FOUND", "message": "Report not found.", "details": {}, "correlationId": "..." } }
 */
export async function getReportDetail(req: Request, res: Response, service: ReportsService): Promise<void> {
  const { workspaceId, reportId } = ReportIdParam.parse(req.params);

  // RBAC: admin and manager only (PRD §13.1).
  const viewer = (req as unknown as { viewer: ViewerCtx }).viewer;
  if (!viewer || (viewer.role !== 'admin' && viewer.role !== 'manager')) {
    throw new AppError('FORBIDDEN_ROLE', { reason: 'admin or manager role required' });
  }

  const flags = (req as unknown as { workspaceFlags: WorkspaceFlagsCtx }).workspaceFlags;
  const pseudonymise = flags?.pseudonymise_names ?? false;

  const result = await service.getReportDetail(
    workspaceId as WorkspaceId,
    reportId as ReportId,
    viewer.userId as UserId,
    pseudonymise,
  );
  res.status(200).json(result);
}
