/**
 * AiGateService — the single gate every AI-producing service calls before
 * invoking an LLMProvider method (PRD §4.1, Rules §9.4/§9.10/§9.11).
 *
 * Two checks, in order:
 *
 *   1. assertAiAvailable(workspaceId)
 *      - workspace_ai_settings.ai_enabled must be TRUE.
 *      - Today's estimated_cost_usd_cents (summed across providers) must be
 *        below daily_cost_cap_usd_cents.
 *      Throws AppError('AI_DISABLED') on either failure. Rules §8.4.8 /
 *      §9.11: callers catch this and degrade by omitting the AI section —
 *      AI outages or budget exhaustion never block the rest of a report.
 *
 *   2. assertInsightScopeAllowed(workspaceId, scope)
 *      - Plan-tier gating (per user instruction): Starter = team-level
 *        insights only; Growth = full including individual/project.
 *      Throws AppError('AI_FEATURE_NOT_IN_PLAN') with `upgrade_to: 'growth'`
 *      when a Starter workspace requests an individual-scoped insight.
 *
 * Also resolves the active LLMProvider for a workspace via ProviderFactory,
 * and records usage after each call (Rules §9.10).
 */

import { AppError } from '../../shared/errors/codes.js';
import type { WorkspaceId } from '../../shared/types/branded.js';
import type { DatabaseTransaction } from '../../shared/db/types.js';
import type { PlanResolver } from '../../shared/billing/plan-limits.js';
import type { LLMProvider } from './llm-provider.interface.js';
import type { ProviderFactory } from './providers/provider-factory.js';
import type { AiSettingsRepository } from './ai-settings.repository.js';

/** Insight scope — drives plan-tier gating. */
export type InsightScope = 'team' | 'project' | 'developer' | 'workload_balance';

export class AiGateService {
  constructor(
    private readonly settingsRepo:    AiSettingsRepository,
    private readonly providerFactory: ProviderFactory,
    private readonly planResolver:    PlanResolver,
    private readonly withTx:          DatabaseTransaction,
  ) {}

  /**
   * Throws AI_DISABLED if the workspace has AI turned off or has exceeded
   * its daily cost cap. Call this BEFORE any LLM invocation.
   *
   * @example
   * await gate.assertAiAvailable(workspaceId);
   * // proceeds only if AI is enabled and under budget
   */
  async assertAiAvailable(workspaceId: WorkspaceId): Promise<void> {
    const settings = await this.settingsRepo.find(workspaceId);
    if (!settings.ai_enabled) {
      throw new AppError('AI_DISABLED', { reason: 'ai_enabled_false' });
    }

    const usage = await this.settingsRepo.findTodayUsage(workspaceId, settings.provider_key);
    const todayCostUsdCents = usage ? Number(usage.estimated_cost_usd_cents) : 0;
    const cap = Number(settings.daily_cost_cap_usd_cents);

    if (todayCostUsdCents >= cap) {
      throw new AppError('AI_DISABLED', {
        reason: 'daily_cost_cap_exceeded',
        daily_cost_cap_usd_cents: cap,
        today_cost_usd_cents: todayCostUsdCents,
      });
    }
  }

  /**
   * Plan-tier gate (per spec): Starter plan workspaces may request
   * team-level insights only (PRD §4.4). Growth plan workspaces may
   * additionally request project-level and developer-level insights.
   * Free plan is treated the same as Starter (most restrictive).
   *
   * @throws AppError('AI_FEATURE_NOT_IN_PLAN') with details.upgrade_to = 'growth'
   *
   * @example
   * await gate.assertInsightScopeAllowed(workspaceId, 'developer');
   * // throws AI_FEATURE_NOT_IN_PLAN for Starter/Free workspaces
   *
   * @example
   * await gate.assertInsightScopeAllowed(workspaceId, 'project');
   * // throws AI_FEATURE_NOT_IN_PLAN for Starter/Free workspaces
   */
  async assertInsightScopeAllowed(workspaceId: WorkspaceId, scope: InsightScope): Promise<void> {
    // team insights: allowed on any plan that has AI enabled.
    if (scope === 'team') return;

    // project + workload_balance + developer insights: Growth plan only.
    const plan = await this.planResolver.resolvePlan(workspaceId);
    if (plan === 'growth') return;

    throw new AppError('AI_FEATURE_NOT_IN_PLAN', { scope, upgrade_to: 'growth' });
  }

  /**
   * Forecasting (PRD §4.6) is Growth-plan only — for ALL forecast kinds,
   * including project-level 'pace'/'pr_backlog' which would otherwise be
   * allowed on any plan under {@link assertInsightScopeAllowed}. This is a
   * stricter, dedicated gate per the task spec ("forecasting is Growth plan
   * only — Starter receives no forecasts").
   *
   * @throws AppError('AI_FEATURE_NOT_IN_PLAN') with details.upgrade_to = 'growth'
   *
   * @example
   * await gate.assertForecastingAllowed(workspaceId);
   * // throws AI_FEATURE_NOT_IN_PLAN for Starter/Free workspaces
   */
  async assertForecastingAllowed(workspaceId: WorkspaceId): Promise<void> {
    const plan = await this.planResolver.resolvePlan(workspaceId);
    if (plan === 'growth') return;

    throw new AppError('AI_FEATURE_NOT_IN_PLAN', { scope: 'forecasting', upgrade_to: 'growth' });
  }

  /**
   * Non-throwing check for whether forecasting is available on this
   * workspace's plan (Growth only, PRD §12.1). Used by read paths
   * (`GET /forecasts`) to set `plan_eligible` without raising.
   *
   * @example
   * const eligible = await gate.isForecastingAllowed(workspaceId);
   * // => false for Starter/Free, true for Growth
   */
  async isForecastingAllowed(workspaceId: WorkspaceId): Promise<boolean> {
    const plan = await this.planResolver.resolvePlan(workspaceId);
    return plan === 'growth';
  }

  /**
   * Manager NL Query (PRD §4.7) is Growth-plan only — for ALL intents. This
   * is a stricter, dedicated gate per the task spec, mirroring
   * {@link assertForecastingAllowed}: Starter/Free workspaces receive a 403
   * with `upgrade_to: 'growth'` rather than a degraded response, since
   * POST /nl-query is a manager-initiated action (unlike the always-on
   * forecasts read path).
   *
   * @throws AppError('AI_FEATURE_NOT_IN_PLAN') with details.upgrade_to = 'growth'
   *
   * @example
   * await gate.assertNlQueryAllowed(workspaceId);
   * // throws AI_FEATURE_NOT_IN_PLAN for Starter/Free workspaces
   */
  async assertNlQueryAllowed(workspaceId: WorkspaceId): Promise<void> {
    const plan = await this.planResolver.resolvePlan(workspaceId);
    if (plan === 'growth') return;

    throw new AppError('AI_FEATURE_NOT_IN_PLAN', { scope: 'nl_query', upgrade_to: 'growth' });
  }

  /**
   * Resolves the active LLMProvider for this workspace based on
   * workspace_ai_settings.provider_key (Rules §9.4).
   *
   * @example
   * const provider = await gate.resolveProvider(workspaceId);
   * const result = await provider.classifyCommit(renderedPrompt);
   */
  async resolveProvider(workspaceId: WorkspaceId): Promise<LLMProvider> {
    const settings = await this.settingsRepo.find(workspaceId);
    return this.providerFactory.resolve(settings.provider_key);
  }

  /**
   * Records one AI call's usage against today's counters (Rules §9.10).
   * Call this AFTER a successful LLM invocation.
   *
   * @example
   * await gate.recordUsage(workspaceId, 'anthropic', 1);
   * // estimatedCostUsdCents is a caller-supplied per-call cost estimate
   */
  async recordUsage(workspaceId: WorkspaceId, providerKey: string, estimatedCostUsdCents: number): Promise<void> {
    await this.withTx(async (tx) => {
      await this.settingsRepo.recordUsage(workspaceId, providerKey, estimatedCostUsdCents, tx);
    });
  }
}
