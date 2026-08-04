/**
 * weekly-aggregates.controller.ts — Read API for Module 3.3 Developer Weekly Aggregates.
 *
 * Routes (workspace-scoped, individual data — consent-gated):
 *   GET /workspaces/:workspaceId/memberships/:membershipId/weekly-aggregates
 *
 * Rules §4.2: every path that returns individual developer data passes
 * through ConsentGuard.assertCanView(viewer, subject, 'metrics') first.
 * Rules §4.3: on 'aggregate_only', no per-week rows, no name — only a
 * neutral combined range summary (activeWeeks + totals).
 * Rules §8.1.4: cursor-paginated list response, max page size 100.
 *
 * Note: aggregates are *computed* for everyone regardless of consent
 * (the metrics.recompute_weekly worker has no consent check — see
 * dev-weekly-aggregates.repository.ts header comment). This controller is
 * the sole place visibility is enforced, mirroring DailyAggregatesController.
 */

import type { Request, Response, NextFunction } from 'express';
import { z }                                     from 'zod';
import { AppError }                              from '../../shared/errors/codes.js';
import { WeeklyAggregatesListQuerySchema }       from './weekly-aggregates.schemas.js';
import type {
  WeeklyAggregatesListResponse,
  WeeklyAggregateRecord,
} from './weekly-aggregates.schemas.js';
import type { DevWeeklyAggregatesRepository, DevWeeklyAggregateRow } from './dev-weekly-aggregates.repository.js';
import type { ConsentGuard, ViewerContext }      from '../consent/consent.guard.js';
import type { MembershipsRepository }            from '../memberships/memberships.repository.js';
import type { WorkspaceId, MembershipId, Role }  from '../../shared/types/branded.js';

const PathParamsSchema = z.object({
  workspaceId:  z.string().uuid(),
  membershipId: z.string().uuid(),
});

/** Opaque pagination cursor: base64url(JSON({ weekStart })). */
function encodeCursor(weekStart: string): string {
  return Buffer.from(JSON.stringify({ weekStart }), 'utf8').toString('base64url');
}

function decodeCursor(cursor: string): { weekStart: string } | null {
  try {
    const parsed = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as { weekStart?: string };
    if (!parsed.weekStart || !/^\d{4}-\d{2}-\d{2}$/.test(parsed.weekStart)) return null;
    return { weekStart: parsed.weekStart };
  } catch {
    return null;
  }
}

function toRecord(row: DevWeeklyAggregateRow): WeeklyAggregateRecord {
  return {
    membershipId:           row.membership_id,
    weekStart:              row.week_start,
    totalCommits:           row.total_commits,
    linesAdded:             row.lines_added,
    linesRemoved:           row.lines_removed,
    filesTouched:           row.files_touched,
    reposTouched:           row.repos_touched,
    projectsTouched:        row.projects_touched,
    activeDays:             row.active_days,
    prsOpened:              row.prs_opened,
    prsMerged:              row.prs_merged,
    reviewsSubmitted:       row.reviews_submitted,
    commentsMade:           row.comments_made,
    avgCommitMessageLength: row.avg_commit_message_length,
    avgDailyCommits:        row.avg_daily_commits,
    consistencyScore:       row.consistency_score,
    busiestDay:             row.busiest_day,
    mostActiveRepositoryId: row.most_active_repository_id,
    mostActiveProjectId:    row.most_active_project_id,
    streakCount:            row.streak_count,
    intentDistribution:     row.intent_distribution,
    computedAt:             row.computed_at.toISOString(),
  };
}

export class WeeklyAggregatesController {
  constructor(
    private readonly aggregatesRepo:  DevWeeklyAggregatesRepository,
    private readonly membershipsRepo: MembershipsRepository,
    private readonly consentGuard:    ConsentGuard,
  ) {}

  /**
   * GET /workspaces/:workspaceId/memberships/:membershipId/weekly-aggregates
   *
   * Returns Module 3.3 per-week (Monday-start) rollups for one developer,
   * newest first.
   * - Developer viewing their own data → always full.
   * - Manager/admin viewing a consented developer (`metrics_consent`) → full.
   * - Manager/admin viewing a non-consented developer → aggregate_only:
   *   no per-week rows, just a combined range summary.
   *
   * @example
   * GET /api/v1/workspaces/ws-uuid/memberships/mem-uuid/weekly-aggregates?from=2026-05-04&to=2026-06-01&page_size=8
   *
   * 200 (full): {
   *   "visibility": "full",
   *   "membershipId": "mem-uuid",
   *   "items": [ { "weekStart": "2026-06-01", "totalCommits": 34, "streakCount": 12, "...": "..." } ],
   *   "nextCursor": "eyJ3ZWVrU3RhcnQiOiIyMDI2LTA1LTI1In0"
   * }
   *
   * 200 (aggregate_only): {
   *   "visibility": "aggregate_only",
   *   "message": "This developer has not granted individual metrics consent.",
   *   "aggregate": { "activeWeeks": 4, "totalCommits": 122, "linesAdded": 4310, "linesRemoved": 1502 }
   * }
   *
   * 403: CONSENT_NOT_GRANTED | TRACKING_PAUSED
   * 404: MEMBERSHIP_NOT_FOUND
   */
  listWeeklyAggregates = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const { workspaceId, membershipId } = PathParamsSchema.parse(req.params);
      const query = WeeklyAggregatesListQuerySchema.parse(req.query);

      const subject = await this.membershipsRepo.findById(
        membershipId as MembershipId,
        workspaceId as WorkspaceId,
      );
      if (!subject) throw new AppError('MEMBERSHIP_NOT_FOUND', { membershipId });

      const authCtx = req as unknown as {
        membership?: { id: MembershipId };
        user?: { id: string; role: Role };
      };
      const viewer: ViewerContext = {
        membershipId: authCtx.membership?.id ?? ('' as MembershipId),
        userId:       authCtx.user?.id ?? '',
        role:         authCtx.user?.role ?? 'admin',
        workspaceId:  workspaceId as WorkspaceId,
      };

      const checked = await this.consentGuard.assertCanView(
        viewer,
        membershipId as MembershipId,
        'metrics',
      );

      if (checked.decision === 'aggregate_only') {
        const summary = await this.aggregatesRepo.summarizeForMembership(
          workspaceId as WorkspaceId,
          membershipId as MembershipId,
          { fromWeek: query.from, toWeek: query.to },
        );
        const response: WeeklyAggregatesListResponse = {
          visibility: 'aggregate_only',
          message:    'This developer has not granted individual metrics consent.',
          aggregate:  summary,
        };
        res.status(200).json(response);
        return;
      }

      const cursor = query.cursor ? decodeCursor(query.cursor) : null;
      if (query.cursor && !cursor) throw new AppError('VALIDATION_ERROR', { field: 'cursor' });

      const rows = await this.aggregatesRepo.listForMembership(
        workspaceId as WorkspaceId,
        membershipId as MembershipId,
        {
          fromWeek:        query.from,
          toWeek:          query.to,
          cursorWeekStart: cursor?.weekStart,
          pageSize:        query.page_size + 1, // +1 for has-next detection
        },
      );

      const hasMore = rows.length > query.page_size;
      const items   = rows.slice(0, query.page_size);
      const last    = items[items.length - 1];
      const nextCursor = hasMore && last ? encodeCursor(last.week_start) : null;

      const response: WeeklyAggregatesListResponse = {
        visibility:   'full',
        membershipId,
        items:        items.map(toRecord),
        nextCursor,
      };
      res.status(200).json(response);
    } catch (err) {
      next(err);
    }
  };
}
