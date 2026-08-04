/**
 * compare.controller.ts
 * PRD §7.5 — Comparative Views: HTTP handlers.
 *
 * Routes (all manager + admin only):
 *   GET /api/v1/workspaces/:workspaceId/dashboard/compare/developers
 *   GET /api/v1/workspaces/:workspaceId/dashboard/compare/projects
 *   GET /api/v1/workspaces/:workspaceId/dashboard/compare/periods
 *
 * RBAC is enforced here before any service call.
 * Consent for individual developer data is enforced in the service layer
 * (CompareService.#assertAllConsented).
 */

import type { Request, Response } from 'express';
import type { Role }              from '../../shared/types/branded.js';
import { AppError }               from '../../shared/errors/codes.js';
import {
  CompareDevelopersQuerySchema,
  CompareProjectsQuerySchema,
  ComparePeriodsQuerySchema,
} from './compare.schemas.js';
import type { CompareService } from './compare.service.js';

/** Only manager + admin may view comparative data. */
const ALLOWED_ROLES = new Set<Role>(['manager', 'admin']);

export class CompareController {
  constructor(private readonly svc: CompareService) {}

  // ---------------------------------------------------------------------------
  // GET /compare/developers
  // ---------------------------------------------------------------------------

  /**
   * Compare 2–5 developers side-by-side over the same date range.
   *
   * CRITICAL: if ANY developer in the set lacks individual_consent, the entire
   * comparison is rejected (service throws COMPARISON_CONSENT_BLOCKED).
   * The frontend must not attempt to drop developers and retry — partial
   * comparisons are forbidden by design.
   *
   * @example
   * GET /api/v1/workspaces/ws-001/dashboard/compare/developers
   *   ?ids=mid-001,mid-002,mid-003&from=2026-06-01&to=2026-06-18
   *
   * 200 OK
   * {
   *   "workspace_id": "ws-001",
   *   "from": "2026-06-01",
   *   "to": "2026-06-18",
   *   "working_days": 13,
   *   "developers": [
   *     {
   *       "membership_id": "mid-001",
   *       "developer_name": "Alice",
   *       "calendar_days": 18,
   *       "working_days": 13,
   *       "total_commits": 42,
   *       "commits_per_working_day": 3.23,
   *       "total_lines_changed": 1200,
   *       "lines_per_working_day": 92.31,
   *       "prs_opened": 5,
   *       "prs_merged": 4,
   *       "prs_per_working_day": 0.38,
   *       "ccs_trend": [{ "date": "2026-06-01", "score": 82.5 }],
   *       "ccs_average": 79.4,
   *       "consistency_rating": "Steady",
   *       "consistency_score": 71.2,
   *       "intent_distribution": {
   *         "feature": 20, "bugfix": 8, "refactor": 5,
   *         "test": 4, "docs": 2, "chore": 2, "unclassified": 1
   *       }
   *     }
   *   ]
   * }
   *
   * 403 Forbidden — COMPARISON_CONSENT_BLOCKED when any developer lacks consent
   * 400 Bad Request — validation error (ids count, date range, etc.)
   * 403 Forbidden — RBAC (developer role not allowed)
   */
  async compareDevelopers(req: Request, res: Response): Promise<void> {
    const role = (req as any).membershipRole as Role | undefined;
    if (!role) {
      throw new AppError('UNAUTHENTICATED');
    }
    if (!ALLOWED_ROLES.has(role)) {
      throw new AppError('FORBIDDEN_ROLE');
    }

    const parsed = CompareDevelopersQuerySchema.safeParse(req.query);
    if (!parsed.success) {
      throw new AppError('VALIDATION_ERROR', parsed.error.flatten());
    }

    const { ids, from, to } = parsed.data;
    const workspaceId       = req.params['workspaceId'] as any;
    const viewer            = (req as any).viewer;

    const result = await this.svc.compareDevelopers(viewer, workspaceId, ids as any[], from, to);
    res.json(result);
  }

  // ---------------------------------------------------------------------------
  // GET /compare/projects
  // ---------------------------------------------------------------------------

  /**
   * Compare 2–3 projects side-by-side over the same date range.
   * No individual consent required (project-level aggregate data only).
   *
   * @example
   * GET /api/v1/workspaces/ws-001/dashboard/compare/projects
   *   ?ids=proj-001,proj-002&from=2026-06-01&to=2026-06-18
   *
   * 200 OK
   * {
   *   "workspace_id": "ws-001",
   *   "from": "2026-06-01",
   *   "to": "2026-06-18",
   *   "working_days": 13,
   *   "projects": [
   *     {
   *       "project_id": "proj-001",
   *       "project_name": "Backend API",
   *       "calendar_days": 18,
   *       "working_days": 13,
   *       "total_commits": 87,
   *       "commits_per_working_day": 6.69,
   *       "total_lines_changed": 3400,
   *       "prs_opened": 12,
   *       "prs_merged": 10,
   *       "pr_merge_rate": 83.3,
   *       "avg_pr_cycle_time_seconds": 72000,
   *       "active_contributors": 6,
   *       "intent_distribution": {
   *         "feature": 40, "bugfix": 18, "refactor": 12,
   *         "test": 8, "docs": 5, "chore": 3, "unclassified": 1
   *       }
   *     }
   *   ]
   * }
   */
  async compareProjects(req: Request, res: Response): Promise<void> {
    const role = (req as any).membershipRole as Role | undefined;
    if (!role) {
      throw new AppError('UNAUTHENTICATED');
    }
    if (!ALLOWED_ROLES.has(role)) {
      throw new AppError('FORBIDDEN_ROLE');
    }

    const parsed = CompareProjectsQuerySchema.safeParse(req.query);
    if (!parsed.success) {
      throw new AppError('VALIDATION_ERROR', parsed.error.flatten());
    }

    const { ids, from, to } = parsed.data;
    const workspaceId       = req.params['workspaceId'] as any;

    const result = await this.svc.compareProjects(workspaceId, ids, from, to);
    res.json(result);
  }

  // ---------------------------------------------------------------------------
  // GET /compare/periods
  // ---------------------------------------------------------------------------

  /**
   * Compare the same developer or project across two date ranges.
   * Developer subject → individual consent enforced in service.
   * Project subject → RBAC only.
   *
   * @example
   * GET /api/v1/workspaces/ws-001/dashboard/compare/periods
   *   ?subjectType=developer&subjectId=mid-001
   *   &rangeA=2026-05-01/2026-05-31&rangeB=2026-06-01/2026-06-18
   *
   * 200 OK
   * {
   *   "workspace_id": "ws-001",
   *   "subject_type": "developer",
   *   "subject_id": "mid-001",
   *   "subject_name": "Alice",
   *   "period_a": {
   *     "from": "2026-05-01", "to": "2026-05-31",
   *     "calendar_days": 31, "working_days": 21,
   *     "total_commits": 68, "commits_per_working_day": 3.24,
   *     "total_lines_changed": 2100, "lines_per_working_day": 100.0,
   *     "prs_opened": 8, "prs_merged": 7, "prs_per_working_day": 0.38,
   *     "ccs_average": 76.2, "consistency_rating": "Steady",
   *     "intent_distribution": { "feature": 30, "bugfix": 15, "refactor": 10,
   *       "test": 5, "docs": 3, "chore": 3, "unclassified": 2 }
   *   },
   *   "period_b": {
   *     "from": "2026-06-01", "to": "2026-06-18",
   *     "calendar_days": 18, "working_days": 13,
   *     "total_commits": 42, "commits_per_working_day": 3.23,
   *     "total_lines_changed": 1200, "lines_per_working_day": 92.31,
   *     "prs_opened": 5, "prs_merged": 4, "prs_per_working_day": 0.38,
   *     "ccs_average": 79.4, "consistency_rating": "Steady",
   *     "intent_distribution": { "feature": 20, "bugfix": 8, "refactor": 5,
   *       "test": 4, "docs": 2, "chore": 2, "unclassified": 1 }
   *   }
   * }
   *
   * 403 Forbidden — CONSENT_NOT_GRANTED when developer subject lacks consent
   */
  async comparePeriods(req: Request, res: Response): Promise<void> {
    const role = (req as any).membershipRole as Role | undefined;
    if (!role) {
      throw new AppError('UNAUTHENTICATED');
    }
    if (!ALLOWED_ROLES.has(role)) {
      throw new AppError('FORBIDDEN_ROLE');
    }

    const parsed = ComparePeriodsQuerySchema.safeParse(req.query);
    if (!parsed.success) {
      throw new AppError('VALIDATION_ERROR', parsed.error.flatten());
    }

    const { subjectType, subjectId, rangeA, rangeB } = parsed.data;
    const workspaceId = req.params['workspaceId'] as any;
    const viewer      = (req as any).viewer;

    const result = await this.svc.comparePeriods(
      viewer, workspaceId, subjectType, subjectId, rangeA, rangeB,
    );
    res.json(result);
  }
}
