/**
 * commit-metrics.controller.ts — Read API for Module 3.1 Commit-Level Metrics.
 *
 * Routes (workspace-scoped, individual data — consent-gated):
 *   GET /workspaces/:workspaceId/memberships/:membershipId/commits
 *
 * Rules §4.2: every path that returns individual developer data passes
 * through ConsentGuard.assertCanView(viewer, subject, 'metrics') first.
 * Rules §4.3: on 'aggregate_only', no per-commit rows, no name — only a
 * neutral combined count (commitCount + netLinesChanged).
 * Rules §8.1.4: cursor-paginated list response, max page size 100.
 */

import type { Request, Response, NextFunction } from 'express';
import { z }                                     from 'zod';
import { AppError }                              from '../../shared/errors/codes.js';
import { CommitMetricsListQuerySchema }          from './commit-metrics.schemas.js';
import type {
  CommitMetricsListResponse,
  CommitMetricRecord,
} from './commit-metrics.schemas.js';
import type { NormalizedEventsRepository, CommitId, MembershipId as IngestionMembershipId } from './normalized-events.repository.js';
import type { ConsentGuard, ViewerContext }      from '../consent/consent.guard.js';
import type { MembershipsRepository }            from '../memberships/memberships.repository.js';
import type { WorkspaceId, MembershipId, Role }  from '../../shared/types/branded.js';
import type { RepositoryId }                     from '../repositories/repositories.repository.js';

const PathParamsSchema = z.object({
  workspaceId:  z.string().uuid(),
  membershipId: z.string().uuid(),
});

/**
 * Opaque pagination cursor: base64url(JSON({ committedAt, id })).
 * Encoded so callers cannot infer column ordering or forge composite keys.
 */
function encodeCursor(committedAt: Date, id: string): string {
  return Buffer.from(JSON.stringify({ committedAt: committedAt.toISOString(), id }), 'utf8')
    .toString('base64url');
}

function decodeCursor(cursor: string): { committedAt: Date; id: CommitId } | null {
  try {
    const parsed = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as
      { committedAt?: string; id?: string };
    if (!parsed.committedAt || !parsed.id) return null;
    const committedAt = new Date(parsed.committedAt);
    if (Number.isNaN(committedAt.getTime())) return null;
    return { committedAt, id: parsed.id as CommitId };
  } catch {
    return null;
  }
}

function toRecord(row: {
  id: string; repository_id: string; sha: string;
  lines_added: number; lines_removed: number; net_lines_changed: number;
  files_added: number; files_modified: number; files_deleted: number; files_renamed: number;
  message_length: number; commit_hour: number; commit_dow: number;
  branch_target: 'main' | 'release' | 'feature' | 'hotfix' | 'other';
  intent_tag: string | null; intent_confidence: number | null; intent_low_confidence: boolean;
  has_issue_ref: boolean; is_force_push: boolean; is_revert: boolean; committed_at: Date;
}): CommitMetricRecord {
  return {
    id:                  row.id,
    repositoryId:        row.repository_id,
    sha:                 row.sha,
    linesAdded:          row.lines_added,
    linesRemoved:        row.lines_removed,
    netLinesChanged:     row.net_lines_changed,
    filesAdded:          row.files_added,
    filesModified:       row.files_modified,
    filesDeleted:        row.files_deleted,
    filesRenamed:        row.files_renamed,
    messageLength:       row.message_length,
    commitHour:          row.commit_hour,
    commitDow:           row.commit_dow,
    branchTarget:        row.branch_target,
    intentTag:           row.intent_tag as CommitMetricRecord['intentTag'],
    intentConfidence:    row.intent_confidence,
    intentLowConfidence: row.intent_low_confidence,
    hasIssueRef:         row.has_issue_ref,
    isForcePush:         row.is_force_push,
    isRevert:            row.is_revert,
    committedAt:         row.committed_at.toISOString(),
  };
}

export class CommitMetricsController {
  constructor(
    private readonly normalizedRepo:  NormalizedEventsRepository,
    private readonly membershipsRepo: MembershipsRepository,
    private readonly consentGuard:    ConsentGuard,
  ) {}

  /**
   * GET /workspaces/:workspaceId/memberships/:membershipId/commits
   *
   * Returns Module 3.1 commit-level metrics for one developer, newest first.
   * - Developer viewing their own data → always full.
   * - Manager/admin viewing a consented developer (`metrics_consent`) → full.
   * - Manager/admin viewing a non-consented developer → aggregate_only:
   *   no names, no per-commit rows, just a combined count + net lines.
   *
   * @example
   * GET /api/v1/workspaces/ws-uuid/memberships/mem-uuid/commits?from=2026-06-01&to=2026-06-07&page_size=20
   *
   * 200 (full): {
   *   "visibility": "full",
   *   "membershipId": "mem-uuid",
   *   "items": [ { "id": "...", "sha": "a1b2c3d", "linesAdded": 42, "...": "..." } ],
   *   "nextCursor": "eyJjb21taXR0ZWRBdCI6IjIwMjYtMDYtMDNUMTQ6MjI6MDkuMDAwWiIsImlkIjoiM2YyYy4uLiJ9"
   * }
   *
   * 200 (aggregate_only): {
   *   "visibility": "aggregate_only",
   *   "message": "This developer has not granted individual metrics consent.",
   *   "aggregate": { "commitCount": 14, "netLinesChanged": 612 }
   * }
   *
   * 403: CONSENT_NOT_GRANTED | TRACKING_PAUSED
   * 404: MEMBERSHIP_NOT_FOUND
   */
  listCommits = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const { workspaceId, membershipId } = PathParamsSchema.parse(req.params);
      const query = CommitMetricsListQuerySchema.parse(req.query);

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

      const repositoryId = query.repository_id as RepositoryId | undefined;

      if (checked.decision === 'aggregate_only') {
        const summary = await this.normalizedRepo.summarizeCommitsForMembership(
          workspaceId as WorkspaceId,
          membershipId as IngestionMembershipId,
          { repositoryId, fromDate: query.from, toDate: query.to },
        );
        const response: CommitMetricsListResponse = {
          visibility: 'aggregate_only',
          message:    'This developer has not granted individual metrics consent.',
          aggregate:  summary,
        };
        res.status(200).json(response);
        return;
      }

      const cursor = query.cursor ? decodeCursor(query.cursor) : null;
      if (query.cursor && !cursor) throw new AppError('VALIDATION_ERROR', { field: 'cursor' });

      const rows = await this.normalizedRepo.listCommitsForMembership(
        workspaceId as WorkspaceId,
        membershipId as IngestionMembershipId,
        {
          repositoryId,
          fromDate:          query.from,
          toDate:            query.to,
          cursorCommittedAt: cursor?.committedAt,
          cursorId:          cursor?.id,
          pageSize:          query.page_size + 1, // +1 for has-next detection
        },
      );

      const hasMore = rows.length > query.page_size;
      const items   = rows.slice(0, query.page_size);
      const last    = items[items.length - 1];
      const nextCursor = hasMore && last ? encodeCursor(last.committed_at, last.id) : null;

      const response: CommitMetricsListResponse = {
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
