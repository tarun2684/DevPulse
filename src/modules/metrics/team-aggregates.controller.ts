/**
 * team-aggregates.controller.ts — Read API for Module 3.5 Team Aggregates.
 *
 * Routes (workspace-scoped, anonymous team data — no ConsentGuard):
 *   GET /workspaces/:workspaceId/team-aggregates
 *
 * Team aggregates are workspace-level anonymous signals (totals, counts,
 * ratios — no developer names). Rules §4.2 (Consent Guard) does NOT apply;
 * visibility is RBAC-only. Any authenticated workspace member (manager,
 * admin, or developer viewing team KPIs per PRD §14.7) may read.
 *
 * Rules §8.1.4: cursor-paginated, max page size 100.
 */

import type { Request, Response, NextFunction } from 'express';
import { z }                                     from 'zod';
import { AppError }                              from '../../shared/errors/codes.js';
import { TeamAggregatesListQuerySchema }         from './team-aggregates.schemas.js';
import type {
  TeamAggregatesListResponse,
  TeamAggregateRecord,
} from './team-aggregates.schemas.js';
import type {
  TeamAggregatesRepository,
  TeamAggregateRow,
} from './team-aggregates.repository.js';
import type { WorkspacesRepository } from '../workspaces/workspaces.repository.js';
import type { WorkspaceId } from '../../shared/types/branded.js';

const PathParamsSchema = z.object({
  workspaceId: z.string().uuid(),
});

/** Opaque pagination cursor: base64url(JSON({ periodStart })). */
function encodeCursor(periodStart: string): string {
  return Buffer.from(JSON.stringify({ periodStart }), 'utf8').toString('base64url');
}

function decodeCursor(cursor: string): { periodStart: string } | null {
  try {
    const parsed = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as { periodStart?: string };
    if (!parsed.periodStart || !/^\d{4}-\d{2}-\d{2}$/.test(parsed.periodStart)) return null;
    return { periodStart: parsed.periodStart };
  } catch {
    return null;
  }
}

function toRecord(row: TeamAggregateRow): TeamAggregateRecord {
  return {
    periodType:            row.period_type,
    periodStart:           row.period_start,
    periodEnd:             row.period_end,
    totalCommits:          row.total_commits,
    totalLinesChanged:     row.total_lines_changed,
    activeMembersCount:    row.active_members_count,
    inactiveMembersCount:  row.inactive_members_count,
    busFactor:             row.bus_factor,
    collaborationDensity:  row.collaboration_density,
    prMergeRate:           row.pr_merge_rate,
    avgPrCycleTimeSeconds: row.avg_pr_cycle_time_seconds,
    computedAt:            row.computed_at.toISOString(),
  };
}

export class TeamAggregatesController {
  constructor(
    private readonly aggregatesRepo: TeamAggregatesRepository,
    private readonly workspacesRepo: WorkspacesRepository,
  ) {}

  /**
   * GET /workspaces/:workspaceId/team-aggregates
   *
   * Returns Module 3.5 workspace-level daily or weekly team rollups, newest
   * first. No consent branching — fully anonymous team-level data.
   *
   * @example
   * GET /api/v1/workspaces/ws-uuid/team-aggregates?period_type=weekly&from=2026-05-04&to=2026-06-01&page_size=12
   *
   * 200: {
   *   "workspaceId": "ws-uuid",
   *   "periodType": "weekly",
   *   "items": [
   *     { "periodStart": "2026-06-01", "totalCommits": 312, "busFactor": 3, "...": "..." }
   *   ],
   *   "nextCursor": "eyJwZXJpb2RTdGFydCI6IjIwMjYtMDUtMjUifQ"
   * }
   *
   * 404: WORKSPACE_NOT_FOUND
   */
  listTeamAggregates = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const { workspaceId } = PathParamsSchema.parse(req.params);
      const query = TeamAggregatesListQuerySchema.parse(req.query);

      const workspace = await this.workspacesRepo.findById(workspaceId as WorkspaceId);
      if (!workspace) throw new AppError('WORKSPACE_NOT_FOUND', { workspaceId });

      const cursor = query.cursor ? decodeCursor(query.cursor) : null;
      if (query.cursor && !cursor) throw new AppError('VALIDATION_ERROR', { field: 'cursor' });

      const rows = await this.aggregatesRepo.listForWorkspace(
        workspaceId as WorkspaceId,
        {
          periodType:         query.period_type,
          fromPeriodStart:    query.from,
          toPeriodStart:      query.to,
          cursorPeriodStart:  cursor?.periodStart,
          pageSize:           query.page_size + 1, // +1 for has-next detection
        },
      );

      const hasMore    = rows.length > query.page_size;
      const items      = rows.slice(0, query.page_size);
      const last       = items[items.length - 1];
      const nextCursor = hasMore && last ? encodeCursor(last.period_start) : null;

      const response: TeamAggregatesListResponse = {
        workspaceId,
        periodType:  query.period_type,
        items:       items.map(toRecord),
        nextCursor,
      };
      res.status(200).json(response);
    } catch (err) {
      next(err);
    }
  };
}
