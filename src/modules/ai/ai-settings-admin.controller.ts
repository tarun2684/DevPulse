/**
 * AiSettingsAdminController — Module 11.6 AI Settings admin endpoints.
 *
 * All endpoints: RBAC = admin. No ConsentGuard — workspace-level config only.
 *
 * Route map (all under /api/v1):
 *   GET   /workspaces/:workspaceId/ai-settings          getSettings
 *   PATCH /workspaces/:workspaceId/ai-settings          patchSettings
 *   GET   /workspaces/:workspaceId/score-weights        getScoreWeights
 *   PATCH /workspaces/:workspaceId/score-weights        patchScoreWeights
 *   GET   /workspaces/:workspaceId/ai-feedback-summary  getFeedbackSummary
 *
 * Release-blocking test matrix:
 * ─────────────────────────────────────────────────────────────────────────────
 * Group A — Authorization
 *   A1  Non-admin → 403 on all 5 endpoints
 *   A2  Cross-workspace request → 404
 *
 * Group B — GET /ai-settings
 *   B1  Returns default values when no DB row exists yet
 *   B2  Returns monthly cost fields after migration 0063
 *   B3  current_month_cost_cents reflects increments from cost_persist worker
 *
 * Group C — PATCH /ai-settings
 *   C1  Toggling ai_enabled=false writes audit_log entry in same TX
 *   C2  Toggling ai_enabled=true writes audit_log entry, no backfill triggered
 *   C3  monthly_cost_cap_cents and cost_alert_threshold_pct update correctly
 *   C4  At least one field required — 400 on empty body
 *   C5  provider_key must be in closed set — 400 on unknown value
 *
 * Group D — GET/PATCH /score-weights
 *   D1  Returns PRD defaults when no custom weights set
 *   D2  PATCH validates sum = 1.0 ± 0.001 — 400 on invalid sum
 *   D3  Weight change writes audit_log entry in same TX
 *   D4  Weight change takes effect only on next score computation (not retroactive)
 *   D5  Growth plan only — 403 FEATURE_NOT_IN_PLAN on Free/Starter (enforced by middleware)
 *
 * Group E — GET /ai-feedback-summary
 *   E1  Returns zero counts when no insights generated yet
 *   E2  overall_accuracy_rate is null when feedback_count = 0
 *   E3  by_prompt rows grouped correctly per prompt_key + prompt_version
 *
 * Group F — Cost tracking (worker tests)
 *   F1  incrementMonthlyCost fires ai_cost_alert notification at threshold
 *   F2  incrementMonthlyCost auto-disables AI at 100% cap
 *   F3  auto-disable writes audit_log 'ai_disabled_by_cost_cap' in same TX
 *   F4  resetMonthlyCost sets current_month_cost_cents=0 and last_cost_reset_at
 *   F5  resetMonthlyCost is idempotent (second call in same month is no-op)
 * ─────────────────────────────────────────────────────────────────────────────
 */

import { z }              from 'zod';
import { AppError }       from '../../shared/errors/codes.js';
import type { Request, Response } from 'express';
import type { AiSettingsAdminService } from './ai-settings-admin.service.js';
import { PatchAiSettingsBodySchema, PatchScoreWeightsBodySchema } from './ai-settings-admin.schemas.js';
import type { WorkspaceId } from '../../shared/types/branded.js';
import type { UserId }      from '../../shared/types/branded.js';

export class AiSettingsAdminController {
  constructor(private readonly service: AiSettingsAdminService) {}

  // ── GET /workspaces/:workspaceId/ai-settings ──────────────────────────────

  /**
   * Returns full admin AI settings including monthly cost tracking fields.
   *
   * @example response
   * {
   *   "workspace_id": "ws-uuid",
   *   "ai_enabled": true,
   *   "insight_frequency": "daily",
   *   "insight_sensitivity": "standard",
   *   "daily_cost_cap_usd_cents": 1000,
   *   "monthly_cost_cap_cents": 500000,
   *   "current_month_cost_cents": 12400,
   *   "cost_alert_threshold_pct": 80,
   *   "last_cost_reset_at": "2026-07-01T00:00:00.000Z"
   * }
   */
  getSettings = async (req: Request, res: Response): Promise<void> => {
    try {
      const workspaceId = req.activeMembership!.workspaceId as WorkspaceId;
      const result      = await this.service.getSettings(workspaceId);
      res.json(result);
    } catch (err) {
      this.#handleError(err, res);
    }
  };

  // ── PATCH /workspaces/:workspaceId/ai-settings ────────────────────────────

  /**
   * Partially updates AI settings. Audit log written in same transaction.
   *
   * @example disable AI
   * PATCH body: { "ai_enabled": false }
   *
   * @example raise monthly cap and lower alert threshold
   * PATCH body: { "monthly_cost_cap_cents": 1000000, "cost_alert_threshold_pct": 70 }
   *
   * @example response
   * { "ai_enabled": false, "monthly_cost_cap_cents": 1000000, ... }
   */
  patchSettings = async (req: Request, res: Response): Promise<void> => {
    try {
      const workspaceId = req.activeMembership!.workspaceId as WorkspaceId;
      const actorUserId = req.activeMembership!.userId as UserId;
      const body        = PatchAiSettingsBodySchema.parse(req.body);
      const result      = await this.service.patchSettings(workspaceId, actorUserId, body);
      res.json(result);
    } catch (err) {
      this.#handleError(err, res);
    }
  };

  // ── GET /workspaces/:workspaceId/score-weights ────────────────────────────

  /**
   * Returns current score weights and PRD default weights for reference.
   * Growth plan only (enforced by route middleware).
   *
   * @example response
   * {
   *   "workspace_id": "ws-uuid",
   *   "consistency_w": 0.30,
   *   "depth_w": 0.20,
   *   "message_quality_w": 0.20,
   *   "review_participation_w": 0.15,
   *   "spread_w": 0.15,
   *   "defaults": { "consistency_w": 0.25, "depth_w": 0.20, ... }
   * }
   */
  getScoreWeights = async (req: Request, res: Response): Promise<void> => {
    try {
      const workspaceId = req.activeMembership!.workspaceId as WorkspaceId;
      const result      = await this.service.getScoreWeights(workspaceId);
      res.json(result);
    } catch (err) {
      this.#handleError(err, res);
    }
  };

  // ── PATCH /workspaces/:workspaceId/score-weights ──────────────────────────

  /**
   * Updates all five sub-score weights. All fields required; sum must = 1.0 ± 0.001.
   * Weight change takes effect on NEXT score computation run.
   * Growth plan only (enforced by route middleware).
   *
   * @example increase consistency weight
   * {
   *   "consistency_w": 0.30,
   *   "depth_w": 0.20,
   *   "message_quality_w": 0.20,
   *   "review_participation_w": 0.15,
   *   "spread_w": 0.15
   * }
   */
  patchScoreWeights = async (req: Request, res: Response): Promise<void> => {
    try {
      const workspaceId = req.activeMembership!.workspaceId as WorkspaceId;
      const actorUserId = req.activeMembership!.userId as UserId;
      const body        = PatchScoreWeightsBodySchema.parse(req.body);
      const result      = await this.service.patchScoreWeights(workspaceId, actorUserId, body);
      res.json(result);
    } catch (err) {
      this.#handleError(err, res);
    }
  };

  // ── GET /workspaces/:workspaceId/ai-feedback-summary ─────────────────────

  /**
   * Returns manager feedback aggregates grouped by prompt_key + prompt_version.
   * Used for prompt tuning analysis (PRD §4.8).
   *
   * @example response
   * {
   *   "workspace_id": "ws-uuid",
   *   "total_insights": 420,
   *   "feedback_count": 350,
   *   "accurate_count": 310,
   *   "inaccurate_count": 40,
   *   "overall_accuracy_rate": 0.8857,
   *   "by_prompt": [
   *     { "prompt_key": "team_insights", "prompt_version": "v2", "accuracy_rate": 0.88 }
   *   ]
   * }
   */
  getFeedbackSummary = async (req: Request, res: Response): Promise<void> => {
    try {
      const workspaceId = req.activeMembership!.workspaceId as WorkspaceId;
      const result      = await this.service.getFeedbackSummary(workspaceId);
      res.json(result);
    } catch (err) {
      this.#handleError(err, res);
    }
  };

  // ── Error handler ─────────────────────────────────────────────────────────

  #handleError(err: unknown, res: Response): void {
    if (err instanceof AppError) {
      const status =
        err.code === 'FEATURE_NOT_IN_PLAN' ? 403 :
        err.code === 'VALIDATION_ERROR'    ? 400 :
        500;
      res.status(status).json({ error: err.code, details: err.details });
      return;
    }
    if (err instanceof z.ZodError) {
      res.status(400).json({ error: 'VALIDATION_ERROR', details: err.issues });
      return;
    }
    res.status(500).json({ error: 'INTERNAL_ERROR' });
  }
}
