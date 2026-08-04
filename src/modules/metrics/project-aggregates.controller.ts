/**
 * project-aggregates.controller.ts — Read API for Module 3.4 Project Aggregates.
 *
 * Routes (workspace-scoped, PROJECT-level data — no ConsentGuard):
 *   GET /workspaces/:workspaceId/projects/:projectId/aggregates
 *
 * Unlike Module 3.2/3.3 (individual developer data), project aggregates
 * report only project-wide totals, counts, and percentages — no per-developer
 * names — so Rules §4.2's Consent Guard does not apply (confirmed decision,
 * see project-aggregates.repository.ts header comment). Visibility is
 * RBAC-only: any authenticated workspace member may read project aggregates,
 * matching PRD §7.4 Project KPIs.
 *
 * Rules §8.1.4: cursor-paginated list response, max page size 100.
 */

import type { Request, Response, NextFunction } from 'express';
import { z }                                     from 'zod';
import { AppError }                              from '../../shared/errors/codes.js';
import { ProjectAggregatesListQuerySchema }      from './project-aggregates.schemas.js';
import type { ProjectAggregatesListResponse, ProjectAggregateRecord } from './project-aggregates.schemas.js';
import type { ProjectAggregatesRepository, ProjectAggregateRow } from './project-aggregates.repository.js';
import type { ProjectsRepository } from '../projects/projects.repository.js';
import type { WorkspaceId }        from '../../shared/types/branded.js';
import type { ProjectId }          from '../projects/projects.repository.js';

const PathParamsSchema = z.object({
  workspaceId: z.string().uuid(),
  projectId:   z.string().uuid(),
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

function toRecord(row: ProjectAggregateRow): ProjectAggregateRecord {
  return {
    projectId:             row.project_id,
    periodType:            row.period_type,
    periodStart:           row.period_start,
    periodEnd:             row.period_end,
    totalCommits:          row.total_commits,
    totalLinesChanged:     row.total_lines_changed,
    activeContributors:    row.active_contributors,
    prsOpened:             row.prs_opened,
    prsMerged:             row.prs_merged,
    prsClosed:             row.prs_closed,
    avgPrCycleTimeSeconds: row.avg_pr_cycle_time_seconds,
    oldestOpenPrAgeDays:   row.oldest_open_pr_age_days,
    intentDistribution:    row.intent_distribution,
    concentrationIndex:    row.concentration_index,
    computedAt:            row.computed_at.toISOString(),
  };
}

export class ProjectAggregatesController {
  constructor(
    private readonly aggregatesRepo: ProjectAggregatesRepository,
    private readonly projectsRepo:   ProjectsRepository,
  ) {}

  /**
   * GET /workspaces/:workspaceId/projects/:projectId/aggregates
   *
   * Returns Module 3.4 daily or weekly project rollups, newest first.
   * No consent branching — project aggregates are project-level data
   * visible to any authenticated workspace member (RBAC enforced upstream
   * by route middleware).
   *
   * @example
   * GET /api/v1/workspaces/ws-uuid/projects/proj-uuid/aggregates?period_type=weekly&from=2026-05-04&to=2026-06-01&page_size=8
   *
   * 200: {
   *   "projectId": "proj-uuid",
   *   "periodType": "weekly",
   *   "items": [ { "periodStart": "2026-06-01", "totalCommits": 142, "concentrationIndex": 34.5, "...": "..." } ],
   *   "nextCursor": "eyJwZXJpb2RTdGFydCI6IjIwMjYtMDUtMjUifQ"
   * }
   *
   * 404: PROJECT_NOT_FOUND
   */
  listProjectAggregates = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const { workspaceId, projectId } = PathParamsSchema.parse(req.params);
      const query = ProjectAggregatesListQuerySchema.parse(req.query);

      const project = await this.projectsRepo.findById(
        projectId as ProjectId,
        workspaceId as WorkspaceId,
      );
      if (!project) throw new AppError('PROJECT_NOT_FOUND', { projectId });

      const cursor = query.cursor ? decodeCursor(query.cursor) : null;
      if (query.cursor && !cursor) throw new AppError('VALIDATION_ERROR', { field: 'cursor' });

      const rows = await this.aggregatesRepo.listForProject(
        workspaceId as WorkspaceId,
        projectId as ProjectId,
        {
          periodType:        query.period_type,
          fromPeriodStart:   query.from,
          toPeriodStart:     query.to,
          cursorPeriodStart: cursor?.periodStart,
          pageSize:          query.page_size + 1, // +1 for has-next detection
        },
      );

      const hasMore = rows.length > query.page_size;
      const items   = rows.slice(0, query.page_size);
      const last    = items[items.length - 1];
      const nextCursor = hasMore && last ? encodeCursor(last.period_start) : null;

      const response: ProjectAggregatesListResponse = {
        projectId,
        periodType: query.period_type,
        items:      items.map(toRecord),
        nextCursor,
      };
      res.status(200).json(response);
    } catch (err) {
      next(err);
    }
  };
}
