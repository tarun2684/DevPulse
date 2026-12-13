/**
 * weekly-digest.controller.ts — HTTP handlers for Module 6.
 *
 * Route map (all under /api/v1):
 *
 *   GET  /workspaces/:workspaceId/reports/weekly
 *        listWeeklyDigests         — paginated list of weekly digests (manager/admin)
 *
 *   GET  /workspaces/:workspaceId/reports/weekly/:weekStart
 *        getWeeklyDigest           — full weekly digest by week_start (manager/admin)
 *
 *   GET  /workspaces/:workspaceId/members/:membershipId/weekly-narrative
 *        getWeeklyNarrativePersonal — developer personal view "My Week in Code"
 *        (developer sees own, manager/admin sees with ai_narrative_consent)
 *
 *   GET  /workspaces/:workspaceId/members/:membershipId/weekly-narrative/history
 *        listWeeklyNarrativeHistory — recent weeks list (developer own / manager with consent)
 *
 *   POST /workspaces/:workspaceId/members/:membershipId/weekly-narrative/share
 *        shareWeeklyNarrativeCard — developer generates a shareable public link
 *
 *   DELETE /workspaces/:workspaceId/members/:membershipId/weekly-narrative/share
 *        revokeWeeklyNarrativeShare — developer revokes the shareable link
 *
 *   GET  /weekly-narrative/shared/:shareToken
 *        getSharedWeeklyNarrative — public endpoint, no auth required
 *
 * Consent (Rules §4):
 *   - getWeeklyDigest: weekly_per_member sections include only consented members.
 *     The section payloads are built at generation time; this endpoint just
 *     reads and returns them.
 *   - getWeeklyNarrativePersonal: developer can always read own narrative.
 *     Manager can read only if ai_narrative_consent is granted for the subject.
 *     Admin: same as manager.
 */

import { z }                                 from 'zod';
import { AppError }                          from '../../shared/errors/codes.js';
import type { Request, Response }            from '../http/types.js';
import type { ReportsRepository }            from './reports.repository.js';
import type { WeeklyDigestRepository }       from './weekly-digest.repository.js';
import type { MembershipsRepository }        from '../memberships/memberships.repository.js';
import type { WorkspaceId }                  from '../../shared/types/branded.js';
import type { MembershipId }                 from '../../shared/types/branded.js';
import {
  WeeklyNarrativePersonalViewSchema,
  NarrativeShareResponseSchema,
  WeeklyNarrativeSharedViewSchema,
}                                            from './weekly-digest.schemas.js';

// ---------------------------------------------------------------------------
// Param / query schemas
// ---------------------------------------------------------------------------

const WorkspaceIdParam = z.object({ workspaceId: z.string().uuid() });
const MembershipIdParam = z.object({ membershipId: z.string().uuid() });

const WeekStartParam = z.object({
  weekStart: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'weekStart must be YYYY-MM-DD'),
});

const ListWeeklyQuery = z.object({
  cursor:   z.string().optional(),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
});

const NarrativeHistoryQuery = z.object({
  limit: z.coerce.number().int().min(1).max(52).default(8),
});

// ---------------------------------------------------------------------------
// Handlers
// ---------------------------------------------------------------------------

/**
 * GET /workspaces/:workspaceId/reports/weekly
 *
 * Returns a cursor-paginated list of weekly digest summaries for the
 * workspace (manager/admin only).
 *
 * @openapi
 * operationId: listWeeklyDigests
 * tags: [Reports]
 * security:
 *   - sessionCookie: []
 *   - bearerToken: []
 * parameters:
 *   - workspaceId (path, uuid)
 *   - cursor (query, optional)
 *   - pageSize (query, 1–100, default 20)
 * responses:
 *   200: { items: ReportSummary[], nextCursor: string | null }
 *   403: FORBIDDEN_ROLE
 *
 * @example response 200
 * {
 *   "items": [
 *     {
 *       "id": "uuid",
 *       "workspaceId": "uuid",
 *       "type": "weekly",
 *       "periodDate": "2026-06-09",
 *       "status": "delivered",
 *       "generatedAt": "2026-06-13T17:05:00Z",
 *       "coveredDates": ["2026-06-09","2026-06-10","2026-06-11","2026-06-12","2026-06-13"]
 *     }
 *   ],
 *   "nextCursor": null
 * }
 */
export async function listWeeklyDigests(
  req:          Request,
  res:          Response,
  reportsRepo:  ReportsRepository,
  retentionMonths = 12,
): Promise<void> {
  const role = req.activeMembership.role;
  if (role !== 'manager' && role !== 'admin') {
    throw new AppError('FORBIDDEN_ROLE', { reason: 'Only managers and admins can list weekly digests.' });
  }

  const { workspaceId } = WorkspaceIdParam.parse(req.params);
  const { cursor, pageSize } = ListWeeklyQuery.parse(req.query);
  const cutoff = new Date();
  cutoff.setMonth(cutoff.getMonth() - retentionMonths);

  const result = await reportsRepo.listForWorkspace(
    workspaceId as WorkspaceId,
    {
      type: 'weekly',
      cursorPeriodDate: cursor,
      retentionCutoffDate: cutoff.toISOString().slice(0, 10),
      pageSize,
    },
  );

  res.status(200).json(result);
}

/**
 * GET /workspaces/:workspaceId/reports/weekly/:weekStart
 *
 * Returns the full weekly digest report for a given week_start (Monday).
 * Sections are returned as-is — consent was enforced at generation time.
 *
 * @openapi
 * operationId: getWeeklyDigest
 * tags: [Reports]
 * security:
 *   - sessionCookie: []
 *   - bearerToken: []
 * parameters:
 *   - workspaceId (path, uuid)
 *   - weekStart (path, YYYY-MM-DD Monday)
 * responses:
 *   200: WeeklyDigestResponse
 *   403: FORBIDDEN_ROLE
 *   404: REPORT_NOT_FOUND
 *
 * @example response 200
 * {
 *   "report": {
 *     "id": "uuid",
 *     "workspaceId": "uuid",
 *     "type": "weekly",
 *     "periodDate": "2026-06-09",
 *     "status": "delivered",
 *     "coveredDates": ["2026-06-09","2026-06-10","2026-06-11","2026-06-12","2026-06-13"],
 *     "generatedAt": "2026-06-13T17:05:00Z"
 *   },
 *   "sections": {
 *     "weeklyTeamSummary": { "weekStart": "2026-06-09", "totalCommits": 87, ... },
 *     "weeklyPerMember": [ { "membershipId": "uuid", "totalCommits": 14, ... } ],
 *     "weeklyAggregate": { "nonConsentedCount": 1, "combinedCommits": 4, "combinedLinesChanged": 180 },
 *     "weeklyHighlight": { "topContributorLabel": "alice", "topContributorScore": 84, ... },
 *     "weeklyHeartbeat": { "teamEnergyScore": 68, "teamSyncMode": "in_sync", ... }
 *   }
 * }
 */
export async function getWeeklyDigest(
  req:          Request,
  res:          Response,
  reportsRepo:  ReportsRepository,
): Promise<void> {
  const role = req.activeMembership.role;
  if (role !== 'manager' && role !== 'admin') {
    throw new AppError('FORBIDDEN_ROLE', { reason: 'Only managers and admins can view weekly digests.' });
  }

  const { workspaceId } = WorkspaceIdParam.parse(req.params);
  const { weekStart }   = WeekStartParam.parse(req.params);

  // findByCoveredDate handles the case where weekStart is within a report's
  // covered_dates (e.g. a Monday that rolled forward held weekend activity).
  const report = await reportsRepo.findByCoveredDate(
    workspaceId as WorkspaceId, 'weekly', weekStart,
  );
  if (!report) {
    throw new AppError('REPORT_NOT_FOUND', { weekStart });
  }

  const sectionRows = await reportsRepo.findSectionsByReportId(report.id);

  // Shape sections into a structured object for the response.
  const sections: Record<string, unknown> = {
    weeklyTeamSummary:              null,
    weeklyPerMember:                [] as unknown[],
    weeklyAggregate:                null,
    weeklyHighlight:                null,
    weeklyHeartbeat:                null,
    // Module 6.2 manager sections
    weeklyManagerVelocity:          null,
    weeklyManagerTopContributor:    null,
    weeklyManagerMostImproved:      null,
    weeklyManagerProjectMomentum:   null,
    weeklyManagerPrHealth:          null,
    weeklyManagerWowChart:          null,
  };

  for (const row of sectionRows) {
    switch (row.section_key) {
      case 'weekly_team_summary':
        sections.weeklyTeamSummary = row.payload; break;
      case 'weekly_per_member':
        (sections.weeklyPerMember as unknown[]).push(row.payload); break;
      case 'weekly_aggregate':
        sections.weeklyAggregate = row.payload; break;
      case 'weekly_highlight':
        sections.weeklyHighlight = row.payload; break;
      case 'weekly_heartbeat':
        sections.weeklyHeartbeat = row.payload; break;
      case 'weekly_manager_velocity':
        sections.weeklyManagerVelocity = row.payload; break;
      case 'weekly_manager_top_contributor':
        sections.weeklyManagerTopContributor = row.payload; break;
      case 'weekly_manager_most_improved':
        sections.weeklyManagerMostImproved = row.payload; break;
      case 'weekly_manager_project_momentum':
        sections.weeklyManagerProjectMomentum = row.payload; break;
      case 'weekly_manager_pr_health':
        sections.weeklyManagerPrHealth = row.payload; break;
      case 'weekly_manager_wow_chart':
        sections.weeklyManagerWowChart = row.payload; break;
    }
  }

  res.status(200).json({
    report: {
      id:           report.id,
      workspaceId:  report.workspace_id,
      type:         report.type,
      periodDate:   report.period_date,
      status:       report.status,
      coveredDates: report.covered_dates,
      generatedAt:  report.generated_at,
    },
    sections,
  });
}

/**
 * GET /workspaces/:workspaceId/members/:membershipId/weekly-narrative
 *
 * Returns the developer's personal "My Week in Code" narrative for the
 * most recent week (or a specific week via ?weekStart=).
 *
 * Access rules:
 *   - Developer: can only read their own narrative (membershipId must match
 *     req.activeMembership.id).
 *   - Manager/Admin: can read only if the subject has ai_narrative_consent.
 *
 * @openapi
 * operationId: getWeeklyNarrativePersonal
 * tags: [Reports, Developer]
 * security:
 *   - sessionCookie: []
 *   - bearerToken: []
 * parameters:
 *   - workspaceId (path, uuid)
 *   - membershipId (path, uuid)
 *   - weekStart (query, optional YYYY-MM-DD Monday — defaults to most recent)
 * responses:
 *   200: WeeklyNarrativePersonalView
 *   403: CONSENT_NOT_GRANTED | FORBIDDEN_ROLE
 *   404: NARRATIVE_NOT_FOUND
 *
 * @example response 200
 * {
 *   "weekStart": "2026-06-09",
 *   "digestDate": "2026-06-13",
 *   "narrative": "This week you made steady progress on the payment module...",
 *   "suggestion": "Consider reviewing at least one PR per day to maintain collaboration momentum.",
 *   "metricSummary": {
 *     "commits": 14, "activeDays": 4, "streakDays": 6, "busiestDay": "2026-06-10",
 *     "mostActiveProject": "payment-service", "prsOpened": 2, "prsMerged": 1, "prsReviewed": 3,
 *     "intentDistribution": { "feature": 8, "bugfix": 4, "refactor": 2 }
 *   },
 *   "detectedPatterns": [],
 *   "confidence": "high",
 *   "planTierAtGeneration": "growth",
 *   "generatedAt": "2026-06-13T17:05:00Z"
 * }
 *
 * @example response 403 CONSENT_NOT_GRANTED
 * { "error": { "code": "CONSENT_NOT_GRANTED", "message": "The developer has not granted AI narrative consent.", "details": {}, "correlationId": "..." } }
 */
export async function getWeeklyNarrativePersonal(
  req:             Request,
  res:             Response,
  weeklyRepo:      WeeklyDigestRepository,
  membershipsRepo: MembershipsRepository,
): Promise<void> {
  const { workspaceId } = WorkspaceIdParam.parse(req.params);
  const { membershipId } = MembershipIdParam.parse(req.params);

  const weekStartRaw = (req.query as Record<string, string>).weekStart;
  if (weekStartRaw) {
    z.string().regex(/^\d{4}-\d{2}-\d{2}$/).parse(weekStartRaw);
  }

  const viewerRole = req.activeMembership.role;
  const viewerMid  = req.activeMembership.membershipId;

  if (viewerRole === 'developer' && viewerMid !== membershipId) {
    throw new AppError('FORBIDDEN_ROLE', { reason: 'Developers can only view their own weekly narrative.' });
  }

  // Manager/admin: enforce ai_narrative_consent.
  if (viewerRole !== 'developer') {
    const subject = await membershipsRepo.findWithConsent(
      membershipId as MembershipId,
    );
    if (!subject) throw new AppError('REPORT_NOT_FOUND', {});
    if (!subject.ai_narrative_consent) {
      throw new AppError('CONSENT_NOT_GRANTED', {
        reason: 'The developer has not granted AI narrative consent.',
      });
    }
  }

  let row;
  if (weekStartRaw) {
    row = await weeklyRepo.findNarrativeCache(
      workspaceId as WorkspaceId,
      membershipId as MembershipId,
      weekStartRaw,
    );
  } else {
    const rows = await weeklyRepo.listRecentNarrativesForMember(
      workspaceId as WorkspaceId,
      membershipId as MembershipId,
      1,
    );
    row = rows[0] ?? null;
  }

  if (!row) throw new AppError('REPORT_NOT_FOUND', { detail: 'No weekly narrative found.' });

  const view = WeeklyNarrativePersonalViewSchema.parse({
    weekStart:            row.week_start,
    digestDate:           row.digest_date,
    narrative:            row.narrative,
    suggestion:           row.suggestion,
    metricSummary:        row.metric_summary,
    detectedPatterns:     row.detected_patterns,
    confidence:           row.confidence,
    planTierAtGeneration: row.plan_tier_at_generation,
    shareToken:           row.share_token ?? null,
    generatedAt:          row.generated_at.toISOString(),
  });

  res.status(200).json(view);
}

/**
 * GET /workspaces/:workspaceId/members/:membershipId/weekly-narrative/history
 *
 * Returns up to `limit` weekly narrative entries (newest first) for the
 * developer's personal view. Same consent rules as getWeeklyNarrativePersonal.
 *
 * @openapi
 * operationId: listWeeklyNarrativeHistory
 * tags: [Reports, Developer]
 * security:
 *   - sessionCookie: []
 *   - bearerToken: []
 * parameters:
 *   - workspaceId (path, uuid)
 *   - membershipId (path, uuid)
 *   - limit (query, 1–52, default 8)
 * responses:
 *   200: { items: WeeklyNarrativePersonalView[] }
 *   403: CONSENT_NOT_GRANTED | FORBIDDEN_ROLE
 *
 * @example response 200
 * {
 *   "items": [
 *     {
 *       "weekStart": "2026-06-09",
 *       "digestDate": "2026-06-13",
 *       "narrative": "This week you...",
 *       "suggestion": "Consider...",
 *       "metricSummary": { "commits": 14, ... },
 *       "detectedPatterns": [],
 *       "confidence": "high",
 *       "planTierAtGeneration": "growth",
 *       "generatedAt": "2026-06-13T17:05:00Z"
 *     }
 *   ]
 * }
 */
export async function listWeeklyNarrativeHistory(
  req:             Request,
  res:             Response,
  weeklyRepo:      WeeklyDigestRepository,
  membershipsRepo: MembershipsRepository,
): Promise<void> {
  const { workspaceId } = WorkspaceIdParam.parse(req.params);
  const { membershipId } = MembershipIdParam.parse(req.params);
  const { limit } = NarrativeHistoryQuery.parse(req.query);

  const viewerRole = req.activeMembership.role;
  const viewerMid  = req.activeMembership.membershipId;

  if (viewerRole === 'developer' && viewerMid !== membershipId) {
    throw new AppError('FORBIDDEN_ROLE', { reason: 'Developers can only view their own weekly narrative history.' });
  }

  if (viewerRole !== 'developer') {
    const subject = await membershipsRepo.findWithConsent(
      membershipId as MembershipId,
    );
    if (!subject) throw new AppError('REPORT_NOT_FOUND', {});
    if (!subject.ai_narrative_consent) {
      throw new AppError('CONSENT_NOT_GRANTED', {
        reason: 'The developer has not granted AI narrative consent.',
      });
    }
  }

  const rows = await weeklyRepo.listRecentNarrativesForMember(
    workspaceId as WorkspaceId,
    membershipId as MembershipId,
    limit,
  );

  const items = rows.map(row => WeeklyNarrativePersonalViewSchema.parse({
    weekStart:            row.week_start,
    digestDate:           row.digest_date,
    narrative:            row.narrative,
    suggestion:           row.suggestion,
    metricSummary:        row.metric_summary,
    detectedPatterns:     row.detected_patterns,
    confidence:           row.confidence,
    planTierAtGeneration: row.plan_tier_at_generation,
    shareToken:           row.share_token ?? null,
    generatedAt:          row.generated_at.toISOString(),
  }));

  res.status(200).json({ items });
}

// ---------------------------------------------------------------------------
// Shareable narrative card — Module 9.2, developer-controlled
// ---------------------------------------------------------------------------

const NarrativeShareQuery = z.object({
  weekStart: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'weekStart must be YYYY-MM-DD'),
});

/**
 * POST /workspaces/:workspaceId/members/:membershipId/weekly-narrative/share
 *
 * Developer generates a public shareable link for their weekly narrative card.
 * Only the developer themselves can call this (their own membershipId).
 * Requires that a narrative exists and was not dropped by the tone guardrail.
 *
 * Query: ?weekStart=YYYY-MM-DD (Monday of the week to share)
 *
 * @openapi
 * operationId: shareWeeklyNarrativeCard
 * tags: [Developer, Reports]
 * security:
 *   - sessionCookie: []
 *   - bearerToken: []
 * parameters:
 *   - workspaceId (path, uuid)
 *   - membershipId (path, uuid)
 *   - weekStart (query, required YYYY-MM-DD Monday)
 * responses:
 *   200: NarrativeShareResponse
 *   403: FORBIDDEN_ROLE (non-developer or wrong developer)
 *   404: NARRATIVE_NOT_FOUND (no narrative for that week, or narrative was dropped)
 *
 * @example response 200
 * {
 *   "weekStart": "2026-06-09",
 *   "shareToken": "550e8400-e29b-41d4-a716-446655440000",
 *   "shareUrl": "/api/v1/weekly-narrative/shared/550e8400-e29b-41d4-a716-446655440000"
 * }
 */
export async function shareWeeklyNarrativeCard(
  req:        Request,
  res:        Response,
  weeklyRepo: WeeklyDigestRepository,
): Promise<void> {
  const { workspaceId } = WorkspaceIdParam.parse(req.params);
  const { membershipId } = MembershipIdParam.parse(req.params);
  const { weekStart }   = NarrativeShareQuery.parse(req.query);

  const viewerRole = req.activeMembership.role;
  const viewerMid  = req.activeMembership.membershipId;

  // Only the developer can share their own card.
  if (viewerRole !== 'developer' || viewerMid !== membershipId) {
    throw new AppError('FORBIDDEN_ROLE', {
      reason: 'Only the developer can share their own weekly narrative card.',
    });
  }

  const row = await weeklyRepo.setShareToken(
    workspaceId as WorkspaceId,
    membershipId as MembershipId,
    weekStart,
  );

  if (!row || !row.share_token) {
    throw new AppError('REPORT_NOT_FOUND', {
      detail: 'No narrative available for this week. The narrative may not have been generated or was dropped by the tone guardrail.',
    });
  }

  const shareUrl = `/api/v1/weekly-narrative/shared/${row.share_token}`;

  res.status(200).json(NarrativeShareResponseSchema.parse({
    weekStart,
    shareToken: row.share_token,
    shareUrl,
  }));
}

/**
 * DELETE /workspaces/:workspaceId/members/:membershipId/weekly-narrative/share
 *
 * Developer revokes the shareable link for a specific week. After revocation,
 * the share token is cleared and the public link returns 410 Gone.
 *
 * Query: ?weekStart=YYYY-MM-DD
 *
 * @openapi
 * operationId: revokeWeeklyNarrativeShare
 * tags: [Developer, Reports]
 * security:
 *   - sessionCookie: []
 *   - bearerToken: []
 * parameters:
 *   - workspaceId (path, uuid)
 *   - membershipId (path, uuid)
 *   - weekStart (query, required YYYY-MM-DD Monday)
 * responses:
 *   204: (no content — share revoked)
 *   403: FORBIDDEN_ROLE
 *   404: REPORT_NOT_FOUND
 */
export async function revokeWeeklyNarrativeShare(
  req:        Request,
  res:        Response,
  weeklyRepo: WeeklyDigestRepository,
): Promise<void> {
  const { workspaceId } = WorkspaceIdParam.parse(req.params);
  const { membershipId } = MembershipIdParam.parse(req.params);
  const { weekStart }   = NarrativeShareQuery.parse(req.query);

  const viewerRole = req.activeMembership.role;
  const viewerMid  = req.activeMembership.membershipId;

  if (viewerRole !== 'developer' || viewerMid !== membershipId) {
    throw new AppError('FORBIDDEN_ROLE', {
      reason: 'Only the developer can revoke their own shareable narrative link.',
    });
  }

  const updated = await weeklyRepo.revokeShareToken(
    workspaceId as WorkspaceId,
    membershipId as MembershipId,
    weekStart,
  );

  if (!updated) {
    throw new AppError('REPORT_NOT_FOUND', { detail: 'No narrative row found for that week.' });
  }

  res.status(204).end();
}

/**
 * GET /api/v1/weekly-narrative/shared/:shareToken
 *
 * Public endpoint — no authentication required. Returns the shared narrative
 * card for the given token. Does not expose membership ID, workspace ID, or
 * metric summary (raw numbers stay private). Returns 410 Gone if the token
 * has been revoked.
 *
 * @openapi
 * operationId: getSharedWeeklyNarrative
 * tags: [Developer, Public]
 * security: []
 * parameters:
 *   - shareToken (path, uuid)
 * responses:
 *   200: WeeklyNarrativeSharedView
 *   404: NARRATIVE_NOT_FOUND (token invalid or never existed)
 *   410: NARRATIVE_REVOKED (token was revoked)
 *
 * @example response 200
 * {
 *   "weekStart": "2026-06-09",
 *   "digestDate": "2026-06-13",
 *   "narrative": "This week you made steady progress on the payment module...",
 *   "suggestion": "Consider reviewing at least one PR per day.",
 *   "detectedPatterns": ["low_review_participation"],
 *   "generatedAt": "2026-06-13T17:05:00Z"
 * }
 */
export async function getSharedWeeklyNarrative(
  req:        Request,
  res:        Response,
  weeklyRepo: WeeklyDigestRepository,
): Promise<void> {
  const shareToken = z.string().uuid().parse((req.params as Record<string, string>).shareToken);

  const row = await weeklyRepo.findByShareToken(shareToken);
  if (!row) {
    // Distinguish "never existed" from "revoked" is not possible without an
    // extra revoked_tokens log. Per §8.2 guidance: 404 for privacy (prevents
    // enumeration of valid tokens by probing for 410 vs 404).
    throw new AppError('REPORT_NOT_FOUND', { detail: 'Shared narrative not found or link has been revoked.' });
  }

  if (!row.narrative) {
    // Should not happen (findByShareToken WHERE narrative IS NOT NULL), but
    // guard defensively.
    throw new AppError('REPORT_NOT_FOUND', {});
  }

  res.status(200).json(WeeklyNarrativeSharedViewSchema.parse({
    weekStart:        row.week_start,
    digestDate:       row.digest_date,
    narrative:        row.narrative,
    suggestion:       row.suggestion,
    detectedPatterns: row.detected_patterns,
    generatedAt:      row.generated_at.toISOString(),
  }));
}
