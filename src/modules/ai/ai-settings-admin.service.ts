/**
 * AiSettingsAdminService — Module 11.6 AI Settings admin surface.
 *
 * Orchestrates:
 *   - GET/PATCH /ai-settings  (extends M4.1 with monthly cost fields)
 *   - GET/PATCH /score-weights  (Growth plan only)
 *   - GET /ai-feedback-summary  (prompt tuning analytics)
 *   - incrementMonthlyCost()    (called by ai.cost_persist worker)
 *   - resetMonthlyCost()        (called by ai.cost_month_reset worker)
 *
 * Rules enforced:
 * §4.7.1 / §13.8  Every mutation writes audit_log in the same transaction.
 * §5.4.3          Notification enqueue happens AFTER the DB transaction commits.
 * §9.10           Cost alert fires at cost_alert_threshold_pct; AI auto-disables at 100%.
 * §5.6.4          All monetary values are BIGINT USD cents.
 *
 * No ConsentGuard — workspace-level configuration only (Rules §4.2.1).
 */

import { AppError }                       from '../../shared/errors/codes.js';
import type { DatabaseTransaction }       from '../../shared/db/types.js';
import type { WorkspaceId, UserId }       from '../../shared/types/branded.js';
import type { AuditRepository }           from '../audit/audit.repository.js';
import type { NotificationsService }      from '../notifications/notifications.service.js';
import type { AiSettingsAdminRepository, AdminAiSettingsRow, ScoreWeightsRow } from './ai-settings-admin.repository.js';
import type {
  AdminAiSettingsResponse,
  PatchAiSettingsBody,
  ScoreWeightsResponse,
  PatchScoreWeightsBody,
  AiFeedbackSummaryResponse,
  FeedbackSummaryRow,
} from './ai-settings-admin.schemas.js';
import { DEFAULT_SCORE_WEIGHTS } from './ai-settings-admin.schemas.js';
import { NotificationType }      from '../notifications/types.js';

// ── Default values matching migration 0024 + 0063 column defaults ─────────────

const SETTINGS_DEFAULTS = {
  ai_enabled:               true,
  provider_key:             'anthropic',
  insight_frequency:        'daily',
  insight_sensitivity:      'standard',
  daily_cost_cap_usd_cents: 1000,
  monthly_cost_cap_cents:   500_000,
  cost_alert_threshold_pct: 80,
} as const;

// ── Row mappers ───────────────────────────────────────────────────────────────

function mapSettings(row: AdminAiSettingsRow): AdminAiSettingsResponse {
  return {
    workspace_id:              row.workspace_id,
    ai_enabled:                row.ai_enabled,
    provider_key:              row.provider_key,
    insight_frequency:         row.insight_frequency as AdminAiSettingsResponse['insight_frequency'],
    insight_sensitivity:       row.insight_sensitivity as AdminAiSettingsResponse['insight_sensitivity'],
    daily_cost_cap_usd_cents:  parseInt(row.daily_cost_cap_usd_cents, 10),
    monthly_cost_cap_cents:    parseInt(row.monthly_cost_cap_cents, 10),
    current_month_cost_cents:  parseInt(row.current_month_cost_cents, 10),
    cost_alert_threshold_pct:  row.cost_alert_threshold_pct,
    last_cost_reset_at:        row.last_cost_reset_at.toISOString(),
    updated_at:                row.updated_at.toISOString(),
  };
}

function mapScoreWeights(row: ScoreWeightsRow, workspaceId: string): ScoreWeightsResponse {
  return {
    workspace_id:           workspaceId,
    consistency_w:          row.consistency_w,
    depth_w:                row.depth_w,
    message_quality_w:      row.message_quality_w,
    review_participation_w: row.review_participation_w,
    spread_w:               row.spread_w,
    defaults:               { ...DEFAULT_SCORE_WEIGHTS },
    updated_at:             row.updated_at.toISOString(),
  };
}

// ── Service ───────────────────────────────────────────────────────────────────

export class AiSettingsAdminService {
  constructor(
    private readonly repo:                AiSettingsAdminRepository,
    private readonly auditRepo:           AuditRepository,
    private readonly notificationsService: NotificationsService,
    private readonly withTransaction:     DatabaseTransaction,
  ) {}

  // ── GET /workspaces/:id/ai-settings ───────────────────────────────────────

  /**
   * Returns the full Module 11.6 admin view of AI settings (including monthly
   * cost fields). Falls back to in-memory defaults when no DB row exists yet.
   *
   * @example
   * const settings = await service.getSettings(workspaceId);
   */
  async getSettings(workspaceId: WorkspaceId): Promise<AdminAiSettingsResponse> {
    const row = await this.repo.findAdminSettings(workspaceId);
    if (row) return mapSettings(row);

    // Row not yet created — return column defaults
    const now = new Date();
    return {
      workspace_id:              workspaceId as string,
      ...SETTINGS_DEFAULTS,
      current_month_cost_cents:  0,
      last_cost_reset_at:        now.toISOString(),
      updated_at:                now.toISOString(),
    };
  }

  // ── PATCH /workspaces/:id/ai-settings ─────────────────────────────────────

  /**
   * Partial update for AI settings. Reads current state, merges, writes
   * audit log in the same transaction.
   *
   * Toggle behaviours:
   * - enabled false→true: no backfill; next scheduled worker run picks up.
   * - enabled true→false: in-flight workers complete; no new calls enqueued.
   *
   * @example disable AI
   * await service.patchSettings(wsId, userId, { ai_enabled: false });
   */
  async patchSettings(
    workspaceId: WorkspaceId,
    actorUserId: UserId,
    body:        PatchAiSettingsBody,
  ): Promise<AdminAiSettingsResponse> {
    return this.withTransaction(async (tx) => {
      const before = await this.repo.findAdminSettings(workspaceId, tx);

      const prior = before ?? {
        ai_enabled:               SETTINGS_DEFAULTS.ai_enabled,
        provider_key:             SETTINGS_DEFAULTS.provider_key,
        insight_frequency:        SETTINGS_DEFAULTS.insight_frequency,
        insight_sensitivity:      SETTINGS_DEFAULTS.insight_sensitivity,
        daily_cost_cap_usd_cents: String(SETTINGS_DEFAULTS.daily_cost_cap_usd_cents),
        monthly_cost_cap_cents:   String(SETTINGS_DEFAULTS.monthly_cost_cap_cents),
        cost_alert_threshold_pct: SETTINGS_DEFAULTS.cost_alert_threshold_pct,
      };

      const target = {
        workspaceId,
        aiEnabled:             body.ai_enabled               ?? prior.ai_enabled,
        providerKey:           body.provider_key             ?? prior.provider_key,
        insightFrequency:      body.insight_frequency        ?? prior.insight_frequency,
        insightSensitivity:    body.insight_sensitivity      ?? prior.insight_sensitivity,
        dailyCostCapUsdCents:  body.daily_cost_cap_usd_cents ?? parseInt(prior.daily_cost_cap_usd_cents, 10),
        monthlyCostCapCents:   body.monthly_cost_cap_cents   ?? parseInt(prior.monthly_cost_cap_cents, 10),
        costAlertThresholdPct: body.cost_alert_threshold_pct ?? prior.cost_alert_threshold_pct,
      };

      const after = await this.repo.upsertAdminSettings(target, tx);

      await this.auditRepo.insert(
        {
          workspaceId,
          actorUserId,
          actionType: 'ai_settings.updated',
          targetType: 'workspace_ai_settings',
          targetId:   workspaceId,
          priorState: {
            ai_enabled:               prior.ai_enabled,
            provider_key:             prior.provider_key,
            insight_frequency:        prior.insight_frequency,
            insight_sensitivity:      prior.insight_sensitivity,
            daily_cost_cap_usd_cents: parseInt(prior.daily_cost_cap_usd_cents, 10),
            monthly_cost_cap_cents:   parseInt(prior.monthly_cost_cap_cents, 10),
            cost_alert_threshold_pct: prior.cost_alert_threshold_pct,
          },
          newState: {
            ai_enabled:               after.ai_enabled,
            provider_key:             after.provider_key,
            insight_frequency:        after.insight_frequency,
            insight_sensitivity:      after.insight_sensitivity,
            daily_cost_cap_usd_cents: parseInt(after.daily_cost_cap_usd_cents, 10),
            monthly_cost_cap_cents:   parseInt(after.monthly_cost_cap_cents, 10),
            cost_alert_threshold_pct: after.cost_alert_threshold_pct,
          },
          metadata: {},
        },
        tx,
      );

      return mapSettings(after);
    });
  }

  // ── GET /workspaces/:id/score-weights ─────────────────────────────────────

  /**
   * Returns current score weights plus PRD default weights for reference.
   * Falls back to defaults when no custom weights have been set.
   * Growth plan only — enforced by route middleware before this is called.
   *
   * @example
   * const weights = await service.getScoreWeights(workspaceId);
   */
  async getScoreWeights(workspaceId: WorkspaceId): Promise<ScoreWeightsResponse> {
    const row = await this.repo.findScoreWeights(workspaceId);
    if (row) return mapScoreWeights(row, workspaceId as string);

    // No custom weights — return defaults
    const now = new Date();
    return {
      workspace_id:           workspaceId as string,
      ...DEFAULT_SCORE_WEIGHTS,
      defaults:               { ...DEFAULT_SCORE_WEIGHTS },
      updated_at:             now.toISOString(),
    };
  }

  // ── PATCH /workspaces/:id/score-weights ───────────────────────────────────

  /**
   * Updates all five sub-score weights atomically.
   * Zod schema has already validated sum = 1.0 ± 0.001 before reaching here.
   * Weight change takes effect on NEXT score computation — existing scores
   * remain pinned to their weights_used snapshot.
   * Growth plan only — enforced by route middleware.
   *
   * @example
   * await service.patchScoreWeights(wsId, userId, {
   *   consistency_w: 0.30, depth_w: 0.20,
   *   message_quality_w: 0.20, review_participation_w: 0.15, spread_w: 0.15,
   * });
   */
  async patchScoreWeights(
    workspaceId: WorkspaceId,
    actorUserId: UserId,
    body:        PatchScoreWeightsBody,
  ): Promise<ScoreWeightsResponse> {
    return this.withTransaction(async (tx) => {
      const before = await this.repo.findScoreWeights(workspaceId, tx);

      const prior = before ?? {
        consistency_w:          DEFAULT_SCORE_WEIGHTS.consistency_w,
        depth_w:                DEFAULT_SCORE_WEIGHTS.depth_w,
        message_quality_w:      DEFAULT_SCORE_WEIGHTS.message_quality_w,
        review_participation_w: DEFAULT_SCORE_WEIGHTS.review_participation_w,
        spread_w:               DEFAULT_SCORE_WEIGHTS.spread_w,
        updated_at:             new Date(),
      };

      const after = await this.repo.upsertScoreWeights(
        {
          workspaceId,
          consistencyW:         body.consistency_w,
          depthW:               body.depth_w,
          messageQualityW:      body.message_quality_w,
          reviewParticipationW: body.review_participation_w,
          spreadW:              body.spread_w,
        },
        tx,
      );

      await this.auditRepo.insert(
        {
          workspaceId,
          actorUserId,
          actionType: 'score_weights.updated',
          targetType: 'score_weights',
          targetId:   workspaceId,
          priorState: {
            consistency_w:          prior.consistency_w,
            depth_w:                prior.depth_w,
            message_quality_w:      prior.message_quality_w,
            review_participation_w: prior.review_participation_w,
            spread_w:               prior.spread_w,
          },
          newState: {
            consistency_w:          after.consistency_w,
            depth_w:                after.depth_w,
            message_quality_w:      after.message_quality_w,
            review_participation_w: after.review_participation_w,
            spread_w:               after.spread_w,
          },
          metadata: {},
        },
        tx,
      );

      return mapScoreWeights(after, workspaceId as string);
    });
  }

  // ── GET /workspaces/:id/ai-feedback-summary ───────────────────────────────

  /**
   * Aggregates insight manager_feedback by prompt_key + prompt_version
   * for prompt-tuning analysis (PRD §4.8 / §11.6).
   *
   * @example
   * const summary = await service.getFeedbackSummary(workspaceId);
   */
  async getFeedbackSummary(workspaceId: WorkspaceId): Promise<AiFeedbackSummaryResponse> {
    const rows = await this.repo.getFeedbackSummary(workspaceId);

    const totalInsights   = rows.reduce((s, r) => s + parseInt(r.total_insights, 10), 0);
    const feedbackCount   = rows.reduce((s, r) => s + parseInt(r.feedback_count, 10), 0);
    const accurateCount   = rows.reduce((s, r) => s + parseInt(r.accurate_count, 10), 0);
    const inaccurateCount = rows.reduce((s, r) => s + parseInt(r.inaccurate_count, 10), 0);

    const overallAccuracyRate = feedbackCount > 0
      ? parseFloat((accurateCount / feedbackCount).toFixed(4))
      : null;

    const byPrompt: AiFeedbackSummaryResponse['by_prompt'] = rows.map((r) => ({
      prompt_key:       r.prompt_key,
      prompt_version:   r.prompt_version,
      total_insights:   parseInt(r.total_insights, 10),
      feedback_count:   parseInt(r.feedback_count, 10),
      accurate_count:   parseInt(r.accurate_count, 10),
      inaccurate_count: parseInt(r.inaccurate_count, 10),
      accuracy_rate:    r.accuracy_rate !== null ? parseFloat(r.accuracy_rate) : null,
    }));

    return {
      workspace_id:         workspaceId as string,
      total_insights:       totalInsights,
      feedback_count:       feedbackCount,
      accurate_count:       accurateCount,
      inaccurate_count:     inaccurateCount,
      overall_accuracy_rate: overallAccuracyRate,
      by_prompt:            byPrompt,
    };
  }

  // ── Worker helpers ────────────────────────────────────────────────────────

  /**
   * Called by ai.cost_persist worker every 5 minutes to drain the in-process
   * cost accumulator into the DB.
   *
   * Evaluates two thresholds post-increment:
   * 1. current >= threshold_pct % of cap → enqueue ai_cost_alert notification
   * 2. current >= 100% of cap → auto-disable AI + enqueue ai_cost_alert
   *    (with auto_disabled=true) + write audit_log 'ai_disabled_by_cost_cap'
   *
   * Notifications are enqueued AFTER the transaction commits (Rules §5.4.3).
   */
  async incrementMonthlyCost(
    workspaceId:    WorkspaceId,
    costDeltaCents: number,
    actorSystemId:  UserId,  // system actor for auto-disable audit
  ): Promise<void> {
    if (costDeltaCents <= 0) return;

    let autoDisabled   = false;
    let alertThreshold = 80;
    let monthCap       = 500_000;
    let currentCost    = 0;

    await this.withTransaction(async (tx) => {
      const updated = await this.repo.incrementMonthCost(workspaceId, costDeltaCents, tx);
      if (!updated) return;

      monthCap    = parseInt(updated.monthly_cost_cap_cents, 10);
      currentCost = parseInt(updated.current_month_cost_cents, 10);
      alertThreshold = updated.cost_alert_threshold_pct;

      // Auto-disable at 100% cap
      if (currentCost >= monthCap && updated.ai_enabled) {
        const disabled = await this.repo.disableByCapExhaustion(workspaceId, tx);
        if (disabled) {
          autoDisabled = true;
          await this.auditRepo.insert(
            {
              workspaceId,
              actorUserId: actorSystemId,
              actionType:  'ai_disabled_by_cost_cap',
              targetType:  'workspace_ai_settings',
              targetId:    workspaceId,
              priorState:  { ai_enabled: true },
              newState:    { ai_enabled: false },
              metadata:    {
                monthly_cost_cap_cents:   monthCap,
                current_month_cost_cents: currentCost,
              },
            },
            tx,
          );
        }
      }
    });

    // Post-TX: enqueue notification if threshold crossed or auto-disabled
    const thresholdCents = Math.ceil(monthCap * alertThreshold / 100);
    if (currentCost >= thresholdCents || autoDisabled) {
      await this.notificationsService.enqueueForAdmins(
        workspaceId,
        NotificationType.AI_COST_ALERT,
        {
          workspace_id:             workspaceId as string,
          current_month_cost_cents: currentCost,
          monthly_cost_cap_cents:   monthCap,
          threshold_pct:            alertThreshold,
          auto_disabled:            autoDisabled,
        },
      ).catch(() => {
        // Non-fatal — cost data is correct even if notification fails.
      });
    }
  }

  /**
   * Called by ai.cost_month_reset repeatable worker on the 1st of each
   * month (workspace timezone). Guarded by last_cost_reset_at < monthStart
   * at the SQL level to prevent double-firing across container restarts.
   *
   * @param monthStart  The exact start of the current month (1st, 00:00:00) in workspace timezone.
   */
  async resetMonthlyCost(
    workspaceId: WorkspaceId,
    monthStart:  Date,
  ): Promise<boolean> {
    const result = await this.repo.resetMonthCost(workspaceId, monthStart);
    return result !== null;
  }
}
