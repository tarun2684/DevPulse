/**
 * commit-context-score.controller.ts — Read API for Module 3.6 Commit Context Score.
 *
 * Routes:
 *   GET /workspaces/:workspaceId/memberships/:membershipId/score
 *       Returns a developer's score history (newest first), cursor-paginated.
 *       Visibility is enforced via ConsentGuard at READ time (Rules §4.2):
 *         - Developer viewing own data    → visibility: 'full'
 *         - Manager + individual consent  → visibility: 'full'
 *         - Manager without consent       → visibility: 'trend_only' (score + trends)
 *
 *   GET /workspaces/:workspaceId/score-weights
 *       Returns the current workspace score weights (admin/manager only).
 *
 *   PUT /workspaces/:workspaceId/score-weights
 *       Upserts workspace score weights. Validates sum = 1.0 ± 1e-6.
 *       Audit-logged in the same transaction as the write (Rules §5.6.1).
 *       Admin only.
 *
 * Rules §8.1.4: cursor-paginated, max page size 100.
 * Rules §4.2.1: ConsentGuard at READ time — never skip.
 */

import type { Request, Response, NextFunction } from 'express';
import { z }                                     from 'zod';
import { AppError }                              from '../../shared/errors/codes.js';
import {
  ScoreHistoryQuerySchema,
  ScoreWeightsBodySchema,
  type ScoreHistoryResponse,
  type ScoreWeightsResponse,
  type FullScoreRecord,
  type TrendOnlyScoreRecord,
  type ScoreRecord,
} from './commit-context-score.schemas.js';
import type {
  CommitContextScoreRepository,
  CommitContextScoreRow,
  ScoreWeightsRow,
} from './commit-context-score.repository.js';
import { CommitContextScoreService }    from './commit-context-score.service.js';
import type { ConsentGuard }            from '../consent/consent.guard.js';
import type { ViewerContext }           from '../consent/consent.guard.js';
import type { WorkspacesRepository }   from '../workspaces/workspaces.repository.js';
import type { MembershipsRepository }  from '../memberships/memberships.repository.js';
import type { WorkspaceId, MembershipId } from '../../shared/types/branded.js';
import type { AuditLogRepository }     from '../../shared/audit/audit-log.repository.js';
import type { DatabaseTransaction }    from '../../shared/db/types.js';
import type { PlanResolver }           from '../../shared/billing/plan-limits.js';
import { hasCapability }               from '../billing/plans.js';
import { nextPlan }                    from '../billing/plans.js';

const PathParamsScoreSchema = z.object({
  workspaceId:  z.string().uuid(),
  membershipId: z.string().uuid(),
});

const PathParamsWeightsSchema = z.object({
  workspaceId: z.string().uuid(),
});

/** Opaque pagination cursor: base64url(JSON({ date })). */
function encodeCursor(date: string): string {
  return Buffer.from(JSON.stringify({ date }), 'utf8').toString('base64url');
}

function decodeCursor(cursor: string): { date: string } | null {
  try {
    const parsed = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as { date?: string };
    if (!parsed.date || !/^\d{4}-\d{2}-\d{2}$/.test(parsed.date)) return null;
    return { date: parsed.date };
  } catch {
    return null;
  }
}

function toFullRecord(row: CommitContextScoreRow): FullScoreRecord {
  return {
    visibility:               'full',
    date:                     row.date,
    score:                    row.score,
    activeDaysInWindow:       row.active_days_in_window,
    consistency:              row.consistency,
    depth:                    row.depth,
    messageQuality:           row.message_quality,
    reviewParticipation:      row.review_participation,
    spread:                   row.spread,
    weightsUsed:              row.weights_used,
    trend7d:                  row.trend_7d,
    trend30d:                 row.trend_30d,
    messageQualityIsHeuristic: row.message_quality_is_heuristic,
    computedAt:               row.computed_at.toISOString(),
  };
}

function toTrendOnlyRecord(row: CommitContextScoreRow): TrendOnlyScoreRecord {
  return {
    visibility:  'trend_only',
    date:        row.date,
    score:       row.score,
    trend7d:     row.trend_7d,
    trend30d:    row.trend_30d,
    computedAt:  row.computed_at.toISOString(),
  };
}

function toWeightsResponse(row: ScoreWeightsRow): ScoreWeightsResponse {
  return {
    workspaceId:          row.workspace_id,
    consistencyW:         row.consistency_w,
    depthW:               row.depth_w,
    messageQualityW:      row.message_quality_w,
    reviewParticipationW: row.review_participation_w,
    spreadW:              row.spread_w,
    updatedAt:            row.updated_at.toISOString(),
  };
}

export class CommitContextScoreController {
  constructor(
    private readonly scoreRepo:       CommitContextScoreRepository,
    private readonly workspacesRepo:  WorkspacesRepository,
    private readonly membershipsRepo: MembershipsRepository,
    private readonly consentGuard:    ConsentGuard,
    private readonly auditLog:        AuditLogRepository,
    private readonly withTransaction: DatabaseTransaction,
    private readonly planResolver:    PlanResolver,
  ) {}

  /**
   * GET /workspaces/:workspaceId/memberships/:membershipId/score
   *
   * Returns score history for a developer. ConsentGuard determines whether
   * the response includes sub-scores (full) or only score + trends (trend_only).
   *
   * @example
   * GET /api/v1/workspaces/ws-uuid/memberships/mem-uuid/score?from=2026-05-01&page_size=30
   *
   * 200 (full):
   * {
   *   "workspaceId": "ws-uuid",
   *   "membershipId": "mem-uuid",
   *   "visibility": "full",
   *   "items": [
   *     {
   *       "visibility": "full",
   *       "date": "2026-06-08",
   *       "score": 72.4,
   *       "activeDaysInWindow": 9,
   *       "consistency": 68.0,
   *       "depth": 85.0,
   *       "messageQuality": 61.0,
   *       "reviewParticipation": 80.0,
   *       "spread": 70.0,
   *       "weightsUsed": { "consistency_w": 0.25, "depth_w": 0.20, "message_quality_w": 0.20, "review_participation_w": 0.20, "spread_w": 0.15 },
   *       "trend7d": 3.2,
   *       "trend30d": -1.5,
   *       "messageQualityIsHeuristic": false,
   *       "computedAt": "2026-06-08T00:03:42.000Z"
   *     }
   *   ],
   *   "nextCursor": "eyJkYXRlIjoiMjAyNi0wNS0yOCJ9"
   * }
   *
   * 200 (trend_only — manager without consent):
   * {
   *   "workspaceId": "ws-uuid",
   *   "membershipId": "mem-uuid",
   *   "visibility": "trend_only",
   *   "items": [
   *     { "visibility": "trend_only", "date": "2026-06-08", "score": 72.4, "trend7d": 3.2, "trend30d": -1.5, "computedAt": "..." }
   *   ],
   *   "nextCursor": null
   * }
   *
   * 403: CONSENT_NOT_GRANTED | TRACKING_PAUSED
   * 404: WORKSPACE_NOT_FOUND | MEMBERSHIP_NOT_FOUND
   */
  getScoreHistory = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const { workspaceId, membershipId } = PathParamsScoreSchema.parse(req.params);
      const query = ScoreHistoryQuerySchema.parse(req.query);

      const workspace = await this.workspacesRepo.findById(workspaceId as WorkspaceId);
      if (!workspace) throw new AppError('WORKSPACE_NOT_FOUND', { workspaceId });

      const membership = await this.membershipsRepo.findById(
        membershipId as MembershipId,
        workspaceId as WorkspaceId,
      );
      if (!membership) throw new AppError('MEMBERSHIP_NOT_FOUND', { membershipId });

      // Enforce ConsentGuard at READ time (Rules §4.2.1)
      const viewer: ViewerContext = {
        membershipId: (req as unknown as { auth: ViewerContext }).auth.membershipId,
        userId:       (req as unknown as { auth: ViewerContext }).auth.userId,
        role:         (req as unknown as { auth: ViewerContext }).auth.role,
        workspaceId:  workspaceId as WorkspaceId,
      };
      const checked = await this.consentGuard.assertCanView(
        viewer, membershipId as MembershipId, 'metrics',
      );

      const cursor = query.cursor ? decodeCursor(query.cursor) : null;
      if (query.cursor && !cursor) throw new AppError('VALIDATION_ERROR', { field: 'cursor' });

      const rows = await this.scoreRepo.listForMembership(
        workspaceId as WorkspaceId,
        membershipId as MembershipId,
        {
          fromDate:   query.from,
          toDate:     query.to,
          cursorDate: cursor?.date,
          pageSize:   query.page_size + 1,
        },
      );

      const hasMore    = rows.length > query.page_size;
      const items      = rows.slice(0, query.page_size);
      const lastItem   = items[items.length - 1];
      const nextCursor = hasMore && lastItem ? encodeCursor(lastItem.date) : null;

      const isFull = checked.decision === 'full';
      const visibility = isFull ? 'full' : 'trend_only';

      const mapped: ScoreRecord[] = items.map(row =>
        isFull ? toFullRecord(row) : toTrendOnlyRecord(row),
      );

      const response: ScoreHistoryResponse = {
        workspaceId,
        membershipId,
        visibility,
        items: mapped,
        nextCursor,
      };
      res.status(200).json(response);
    } catch (err) {
      next(err);
    }
  };

  /**
   * GET /workspaces/:workspaceId/score-weights
   *
   * Returns current workspace score weights. Falls back to defaults if none
   * have been configured. Manager/admin only.
   *
   * @example
   * GET /api/v1/workspaces/ws-uuid/score-weights
   *
   * 200:
   * {
   *   "workspaceId": "ws-uuid",
   *   "consistencyW": 0.25,
   *   "depthW": 0.20,
   *   "messageQualityW": 0.20,
   *   "reviewParticipationW": 0.20,
   *   "spreadW": 0.15,
   *   "updatedAt": "2026-06-08T00:00:00.000Z"
   * }
   */
  getScoreWeights = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const { workspaceId } = PathParamsWeightsSchema.parse(req.params);

      const workspace = await this.workspacesRepo.findById(workspaceId as WorkspaceId);
      if (!workspace) throw new AppError('WORKSPACE_NOT_FOUND', { workspaceId });

      const weights = await this.scoreRepo.getWeights(workspaceId as WorkspaceId);
      res.status(200).json(toWeightsResponse(weights));
    } catch (err) {
      next(err);
    }
  };

  /**
   * PUT /workspaces/:workspaceId/score-weights
   *
   * Upserts workspace score weights. All five weights must sum to 1.0.
   * Audit-logged in the same transaction as the write (Rules §5.6.1).
   * Admin only.
   *
   * @example
   * PUT /api/v1/workspaces/ws-uuid/score-weights
   * {
   *   "consistency_w": 0.30,
   *   "depth_w": 0.20,
   *   "message_quality_w": 0.20,
   *   "review_participation_w": 0.15,
   *   "spread_w": 0.15
   * }
   *
   * 200: ScoreWeightsResponse
   * 400: VALIDATION_ERROR (weights don't sum to 1.0)
   * 404: WORKSPACE_NOT_FOUND
   */
  upsertScoreWeights = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const { workspaceId } = PathParamsWeightsSchema.parse(req.params);
      const body = ScoreWeightsBodySchema.parse(req.body);

      const plan = await this.planResolver.resolvePlan(workspaceId as WorkspaceId);
      if (!hasCapability(plan, 'customMetricWeights')) {
        throw new AppError('FEATURE_NOT_IN_PLAN', {
          requiredCapability: 'customMetricWeights',
          currentPlan:        plan,
          upgradeTo:          nextPlan(plan),
        });
      }

      const workspace = await this.workspacesRepo.findById(workspaceId as WorkspaceId);
      if (!workspace) throw new AppError('WORKSPACE_NOT_FOUND', { workspaceId });

      // Service-layer sum validation (supplement to Zod refine — defence in depth)
      CommitContextScoreService.validateWeights(body);

      // Write + audit in a single transaction (Rules §5.6.1)
      const weights = await this.withTransaction(async (tx) => {
        const updated = await this.scoreRepo.upsertWeights(
          workspaceId as WorkspaceId,
          body,
          tx,
        );
        await this.auditLog.insert({
          workspaceId: workspaceId as WorkspaceId,
          actorMembershipId: (req as unknown as { auth: ViewerContext }).auth.membershipId,
          action:     'score_weights.updated',
          targetType: 'workspace',
          targetId:   workspaceId,
          payload:    body,
        }, tx);
        return updated;
      });

      res.status(200).json(toWeightsResponse(weights));
    } catch (err) {
      next(err);
    }
  };
}
