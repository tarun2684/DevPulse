/**
 * daily-aggregates.controller.ts — Read API for Module 3.2 Developer Daily Aggregates.
 *
 * Routes (workspace-scoped, individual data — consent-gated):
 *   GET /workspaces/:workspaceId/memberships/:membershipId/daily-aggregates
 *
 * Rules §4.2: every path that returns individual developer data passes
 * through ConsentGuard.assertCanView(viewer, subject, 'metrics') first.
 * Rules §4.3: on 'aggregate_only', no per-day rows, no name — only a
 * neutral combined range summary (activeDays + totals).
 * Rules §8.1.4: cursor-paginated list response, max page size 100.
 *
 * Note: aggregates are *computed* for everyone regardless of consent
 * (the metrics.recompute_daily worker has no consent check — see
 * dev-daily-aggregates.repository.ts header comment). This controller is
 * the sole place visibility is enforced, per the task's explicit
 * compute-vs-read separation requirement.
 */

import type { Request, Response, NextFunction } from 'express';
import { z }                                     from 'zod';
import { AppError }                              from '../../shared/errors/codes.js';
import { DailyAggregatesListQuerySchema }        from './daily-aggregates.schemas.js';
import type {
  DailyAggregatesListResponse,
  DailyAggregateRecord,
} from './daily-aggregates.schemas.js';
import type { DevDailyAggregatesRepository, DevDailyAggregateRow } from './dev-daily-aggregates.repository.js';
import type { ConsentGuard, ViewerContext }      from '../consent/consent.guard.js';
import type { MembershipsRepository }            from '../memberships/memberships.repository.js';
import type { WorkspaceId, MembershipId, Role }  from '../../shared/types/branded.js';

const PathParamsSchema = z.object({
  workspaceId:  z.string().uuid(),
  membershipId: z.string().uuid(),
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

function toRecord(row: DevDailyAggregateRow): DailyAggregateRecord {
  return {
    membershipId:           row.membership_id,
    date:                   row.date,
    totalCommits:           row.total_commits,
    linesAdded:             row.lines_added,
    linesRemoved:           row.lines_removed,
    filesTouched:           row.files_touched,
    reposTouched:           row.repos_touched,
    projectsTouched:        row.projects_touched,
    activeWorkingWindow: {
      firstCommitAt: row.first_commit_at ? row.first_commit_at.toISOString() : null,
      lastCommitAt:  row.last_commit_at  ? row.last_commit_at.toISOString()  : null,
    },
    prsOpened:              row.prs_opened,
    prsMerged:              row.prs_merged,
    reviewsSubmitted:       row.reviews_submitted,
    commentsMade:           row.comments_made,
    avgCommitMessageLength: row.avg_commit_message_length,
    intentDistribution:     row.intent_distribution,
    computedAt:             row.computed_at.toISOString(),
  };
}

export class DailyAggregatesController {
  constructor(
    private readonly aggregatesRepo:  DevDailyAggregatesRepository,
    private readonly membershipsRepo: MembershipsRepository,
    private readonly consentGuard:    ConsentGuard,
  ) {}

  /**
   * GET /workspaces/:workspaceId/memberships/:membershipId/daily-aggregates
   *
   * Returns Module 3.2 per-day rollups for one developer, newest first.
   * - Developer viewing their own data → always full.
   * - Manager/admin viewing a consented developer (`metrics_consent`) → full.
   * - Manager/admin viewing a non-consented developer → aggregate_only:
   *   no per-day rows, just a combined range summary.
   *
   * @example
   * GET /api/v1/workspaces/ws-uuid/memberships/mem-uuid/daily-aggregates?from=2026-06-01&to=2026-06-07&page_size=14
   *
   * 200 (full): {
   *   "visibility": "full",
   *   "membershipId": "mem-uuid",
   *   "items": [ { "date": "2026-06-03", "totalCommits": 7, "...": "..." } ],
   *   "nextCursor": "eyJkYXRlIjoiMjAyNi0wNi0wMSJ9"
   * }
   *
   * 200 (aggregate_only): {
   *   "visibility": "aggregate_only",
   *   "message": "This developer has not granted individual metrics consent.",
   *   "aggregate": { "activeDays": 5, "totalCommits": 31, "linesAdded": 1180, "linesRemoved": 402 }
   * }
   *
   * 403: CONSENT_NOT_GRANTED | TRACKING_PAUSED
   * 404: MEMBERSHIP_NOT_FOUND
   */
  listDailyAggregates = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const { workspaceId, membershipId } = PathParamsSchema.parse(req.params);
      const query = DailyAggregatesListQuerySchema.parse(req.query);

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
          { fromDate: query.from, toDate: query.to },
        );
        const response: DailyAggregatesListResponse = {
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
          fromDate:   query.from,
          toDate:     query.to,
          cursorDate: cursor?.date,
          pageSize:   query.page_size + 1, // +1 for has-next detection
        },
      );

      const hasMore = rows.length > query.page_size;
      const items   = rows.slice(0, query.page_size);
      const last    = items[items.length - 1];
      const nextCursor = hasMore && last ? encodeCursor(last.date) : null;

      const response: DailyAggregatesListResponse = {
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
