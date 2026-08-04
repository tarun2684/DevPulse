/**
 * individual-kpis.controller.ts
 * PRD §7.3 — Individual KPI dashboard: HTTP handlers.
 *
 * Routes (manager + admin only):
 *   GET /api/v1/workspaces/:workspaceId/dashboard/individual/:membershipId
 *   GET /api/v1/workspaces/:workspaceId/dashboard/individual/:membershipId/score-trend
 *
 * RBAC:
 *   - manager + admin → allowed.
 *   - developer hitting these endpoints for ANOTHER developer → FORBIDDEN_ROLE.
 *   - Developer viewing their own data uses Module 9 /me/* endpoints (PRD §9.1).
 *   - Unauthenticated → 401 (no role present).
 *
 * Consent is enforced inside the service layer. The controller does not
 * call assertCanView directly — it delegates to IndividualKpisService which
 * applies the correct consent decision and returns the right response shape.
 *
 * Response always includes a `consent_status` field so the frontend renders
 * the correct locked/unlocked state without checking the HTTP status code.
 */

import type { Request, Response } from 'express';
import type { Role }              from '../../shared/types/branded.js';
import { AppError }               from '../../shared/errors/codes.js';
import {
  IndividualKpiQuerySchema,
  ScoreTrendQuerySchema,
} from './individual-kpis.schemas.js';
import type { IndividualKpisService } from './individual-kpis.service.js';

/** Only manager + admin may view individual developer data from these endpoints. */
const ALLOWED_ROLES = new Set<Role>(['manager', 'admin']);

export class IndividualKpisController {
  constructor(private readonly svc: IndividualKpisService) {}

  // ---------------------------------------------------------------------------
  // GET /individual/:membershipId
  // ---------------------------------------------------------------------------

  /**
   * Full individual KPI drilldown — consent determines response shape.
   *
   * - consent_status='full':             developer has individual_consent + metrics_consent
   * - consent_status='score_trend_only': developer has accepted_no_consent/pending/
   *                                      individual_consent with metrics_consent=false
   * - HTTP 403 CONSENT_NOT_GRANTED:      not_invited
   * - HTTP 403 TRACKING_PAUSED:          paused
   * - HTTP 403 FORBIDDEN_ROLE:           developer role (not their own data endpoint)
   * - HTTP 401:                          unauthenticated
   *
   * @example
   * GET /api/v1/workspaces/ws-001/dashboard/individual/mid-001?from=2026-06-01&to=2026-06-18
   *
   * 200 — full
   * {
   *   "membership_id": "mid-001",
   *   "developer_name": "Alice",
   *   "from": "2026-06-01",
   *   "to": "2026-06-18",
   *   "consent_status": "full",
   *   "commit_frequency_chart": [{ "date": "2026-06-01", "commits": 3 }],
   *   "lines_changed_chart": [{ "date": "2026-06-01", "lines_added": 120, "lines_removed": 45 }],
   *   "ccs_trend": [{ "date": "2026-06-01", "score": 82.5 }],
   *   "ccs_sub_scores": {
   *     "consistency": 88.0, "depth": 75.0, "message_quality": 80.0,
   *     "review_participation": 90.0, "spread": 70.0,
   *     "weights_used": { "consistency_w": 0.25, "depth_w": 0.20,
   *       "message_quality_w": 0.20, "review_participation_w": 0.20, "spread_w": 0.15 }
   *   },
   *   "trend_7d": 2.1,
   *   "trend_30d": 5.3,
   *   "active_hours_heatmap": [{ "day_of_week": 1, "hour_of_day": 10, "commit_count": 12 }],
   *   "prs_authored": 5,
   *   "prs_reviewed": 8,
   *   "pr_ratio": 1.6,
   *   "current_streak": 7,
   *   "streak_record": 12,
   *   "most_active_project_id": "proj-001",
   *   "consistency_rating": "Steady",
   *   "consistency_score": 74.2,
   *   "commit_intent_breakdown": {
   *     "feature": 12, "bugfix": 5, "refactor": 3,
   *     "test": 2, "docs": 1, "chore": 1, "unclassified": 0
   *   }
   * }
   *
   * 200 — score_trend_only (no individual consent)
   * {
   *   "membership_id": "mid-001",
   *   "from": "2026-06-01",
   *   "to": "2026-06-18",
   *   "consent_status": "score_trend_only",
   *   "ccs_trend": [{ "date": "2026-06-01", "score": 82.5 }],
   *   "trend_7d": 2.1,
   *   "trend_30d": 5.3
   * }
   */
  async getIndividualKpis(req: Request, res: Response): Promise<void> {
    const role = (req as any).membershipRole as Role | undefined;
    if (!role) {
      throw new AppError('UNAUTHENTICATED');
    }
    if (!ALLOWED_ROLES.has(role)) {
      // developer role → 403 FORBIDDEN_ROLE
      throw new AppError('FORBIDDEN_ROLE');
    }

    const parsed = IndividualKpiQuerySchema.safeParse(req.query);
    if (!parsed.success) {
      throw new AppError('VALIDATION_ERROR', parsed.error.flatten());
    }

    const { from, to }  = parsed.data;
    const workspaceId   = (req as any).workspaceId;
    const membershipId  = req.params['membershipId'] as any;
    const viewer        = (req as any).viewer;

    const result = await this.svc.getIndividualKpis(
      viewer, workspaceId, membershipId, from, to,
    );
    res.json(result);
  }

  // ---------------------------------------------------------------------------
  // GET /individual/:membershipId/score-trend
  // ---------------------------------------------------------------------------

  /**
   * Score-trend-only endpoint.
   * Always returns consent_status='score_trend_only'.
   *
   * Allowed for: accepted_no_consent, individual_consent (any metrics_consent).
   * NOT allowed for: not_invited (→ 403), pending (→ 403), paused (→ 403).
   *
   * @example
   * GET /api/v1/workspaces/ws-001/dashboard/individual/mid-001/score-trend?days=30
   *
   * 200
   * {
   *   "membership_id": "mid-001",
   *   "from": "2026-05-19",
   *   "to": "2026-06-18",
   *   "consent_status": "score_trend_only",
   *   "trend": [{ "date": "2026-05-19", "score": 79.2 }, { "date": "2026-05-20", "score": 81.5 }],
   *   "trend_7d": 2.1,
   *   "trend_30d": 5.3
   * }
   *
   * 403 CONSENT_NOT_GRANTED — not_invited or pending
   * 403 TRACKING_PAUSED    — paused
   * 403 FORBIDDEN_ROLE     — developer role
   * 401                    — unauthenticated
   */
  async getScoreTrend(req: Request, res: Response): Promise<void> {
    const role = (req as any).membershipRole as Role | undefined;
    if (!role) {
      throw new AppError('UNAUTHENTICATED');
    }
    if (!ALLOWED_ROLES.has(role)) {
      throw new AppError('FORBIDDEN_ROLE');
    }

    const parsed = ScoreTrendQuerySchema.safeParse(req.query);
    if (!parsed.success) {
      throw new AppError('VALIDATION_ERROR', parsed.error.flatten());
    }

    const { days }     = parsed.data;
    const workspaceId  = (req as any).workspaceId;
    const membershipId = req.params['membershipId'] as any;

    const result = await this.svc.getScoreTrend(workspaceId, membershipId, days);
    res.json(result);
  }
}
