/**
 * forecasting.service.ts — Module 4.6 Forecasting (PRD §4.6, migration 0030).
 *
 * Dispatched weekly per workspace by the ai.forecast BullMQ repeatable job.
 * Computes three forecast kinds and UPSERTs each into `forecasts`,
 * overwriting the prior value for the same subject (task spec).
 *
 * Gating (PRD §12.1): forecasting is Growth-plan only, for ALL kinds —
 * `AiGateService.assertForecastingAllowed` is checked FIRST; Starter/Free
 * workspaces get a 'skipped' run with skip_reason='plan_not_eligible' and no
 * forecasts are computed (Rules §5.2.5 idempotency, mirrors
 * insight_generation_runs).
 *
 * AI outage fallback (Rules §9.11, extended per task spec): if
 * `assertAiAvailable` throws AI_DISABLED, this service does NOT skip —
 * it falls back to `statistical-fallback.ts` (deterministic linear
 * regression / trend counting) so a forecast result is ALWAYS produced.
 *
 * Consent (Rules §4.2.1, PRD §4.6): the 'inactivity' forecast's developer
 * label is resolved ONCE here via ConsentRepository, BEFORE constructing the
 * LLM/statistical context — "a team member" without
 * ai_narrative_consent, the developer's real name with it. This resolved
 * label is baked into `forecasts.result` at compute time.
 *
 * Each project / developer is processed in its own try/catch so one
 * failure doesn't block the rest (same pattern as DailyInsightsService).
 */

import type { WorkspaceId, MembershipId } from '../../shared/types/branded.js';
import type { ProjectId } from '../projects/projects.repository.js';
import { AppError } from '../../shared/errors/codes.js';
import type { AiGateService } from './ai-gate.service.js';
import type { ForecastsRepository } from './forecasts.repository.js';
import type { InsightsRepository } from './insights.repository.js';
import type { MembershipsRepository } from '../memberships/memberships.repository.js';
import type { ConsentRepository } from '../consent/consent.repository.js';
import type { ProjectForecastContext, DeveloperForecastContext, Forecast } from './llm-provider.interface.js';
import {
  assessPaceStatistically,
  assessInactivityStatistically,
  assessPrBacklogStatistically,
} from './forecasting/statistical-fallback.js';

/** Estimated per-call cost recorded against the daily AI cost cap (Rules §9.10). */
const ESTIMATED_COST_PER_CALL_USD_CENTS = 1;

/** Trailing weeks of velocity/PR-flow history fed to pace/pr_backlog forecasts. */
const PROJECT_HISTORY_WEEKS = 8;

/** Trailing weeks of commit history fed to the inactivity forecast (2+ consecutive declining weeks needs at least this many). */
const DEVELOPER_HISTORY_WEEKS = 4;

/** Label used in place of a developer's name when ai_narrative_consent is not granted (PRD §4.6). */
const NO_CONSENT_LABEL = 'a team member';

export interface ForecastingServiceDeps {
  aiGate:          AiGateService;
  forecastsRepo:   ForecastsRepository;
  insightsRepo:    InsightsRepository;
  membershipsRepo: MembershipsRepository;
  consentRepo:     ConsentRepository;
  logger: {
    info:  (m: string, ctx?: object) => void;
    warn:  (m: string, ctx?: object) => void;
    error: (m: string, ctx?: object) => void;
  };
}

export type ForecastingRunResult =
  | { status: 'skipped'; skipReason: string }
  | { status: 'complete'; forecastsGenerated: number };

export class ForecastingService {
  constructor(private readonly deps: ForecastingServiceDeps) {}

  /**
   * @example
   * const result = await service.generateForWorkspace(wsId, '2026-06-08');
   * // => { status: 'complete', forecastsGenerated: 7 }
   */
  async generateForWorkspace(workspaceId: WorkspaceId, weekStart: string): Promise<ForecastingRunResult> {
    const { aiGate, forecastsRepo, logger } = this.deps;

    // --- Plan gate (PRD §12.1: forecasting is Growth-only, ALL kinds) -------
    try {
      await aiGate.assertForecastingAllowed(workspaceId);
    } catch (err) {
      const reason = err instanceof AppError ? 'plan_not_eligible' : 'forecasting_gate_error';
      await forecastsRepo.skipRun(workspaceId, weekStart, reason);
      logger.info('ai.forecast: skipped', { workspaceId, weekStart, reason });
      return { status: 'skipped', skipReason: reason };
    }

    await forecastsRepo.startRun(workspaceId, weekStart);

    // --- AI availability — outage falls back to statistics, never skips ----
    let aiAvailable = true;
    try {
      await aiGate.assertAiAvailable(workspaceId);
    } catch {
      aiAvailable = false;
      logger.warn('ai.forecast: AI unavailable, using statistical fallback for all forecasts', { workspaceId, weekStart });
    }

    let forecastsGenerated = 0;

    forecastsGenerated += await this.#generateProjectForecasts(workspaceId, weekStart, aiAvailable);
    forecastsGenerated += await this.#generateDeveloperInactivityForecasts(workspaceId, weekStart, aiAvailable);

    await forecastsRepo.completeRun(workspaceId, weekStart, forecastsGenerated);
    logger.info('ai.forecast: complete', { workspaceId, weekStart, forecastsGenerated });

    return { status: 'complete', forecastsGenerated };
  }

  // ---------------------------------------------------------------------------
  // 'pace' + 'pr_backlog' — per active project
  // ---------------------------------------------------------------------------

  async #generateProjectForecasts(workspaceId: WorkspaceId, weekStart: string, aiAvailable: boolean): Promise<number> {
    const { aiGate, forecastsRepo, insightsRepo, logger } = this.deps;
    let count = 0;

    const projects = await insightsRepo.findActiveProjects(workspaceId);

    for (const project of projects) {
      try {
        const weeklyVelocity = await forecastsRepo.getProjectWeeklyVelocity(workspaceId, project.project_id, PROJECT_HISTORY_WEEKS);
        const weeklyPrFlow = await forecastsRepo.getProjectWeeklyPrFlow(workspaceId, project.project_id, PROJECT_HISTORY_WEEKS);

        const ctx: ProjectForecastContext = {
          workspaceId,
          projectId: project.project_id,
          projectName: project.name,
          weeklyVelocity,
          weeklyPrFlow,
        };

        const paceForecast = await this.#computePaceForecast(ctx, aiAvailable);
        await forecastsRepo.upsertForecast({
          workspaceId,
          kind: 'pace',
          subjectType: 'project',
          subjectId: project.project_id,
          result: paceForecast,
          confidence: paceForecast.confidence,
        });
        count++;

        const backlogForecast = await this.#computePrBacklogForecast(ctx, aiAvailable);
        await forecastsRepo.upsertForecast({
          workspaceId,
          kind: 'pr_backlog',
          subjectType: 'project',
          subjectId: project.project_id,
          result: backlogForecast,
          confidence: backlogForecast.confidence,
        });
        count++;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        logger.error('ai.forecast: project forecast failed', { workspaceId, weekStart, projectId: project.project_id, error: msg });
      }
    }

    return count;
  }

  async #computePaceForecast(ctx: ProjectForecastContext, aiAvailable: boolean): Promise<Forecast> {
    const { aiGate, insightsRepo } = this.deps;

    if (aiAvailable) {
      const template = await insightsRepo.getActivePromptTemplate('pace_forecast');
      if (template) {
        const provider = await aiGate.resolveProvider(ctx.workspaceId);
        const renderedPrompt = renderProjectForecastPrompt(template.body, ctx);
        const forecast = await provider.forecastProjectPace(ctx, renderedPrompt);
        await aiGate.recordUsage(ctx.workspaceId, provider.getProviderKey(), ESTIMATED_COST_PER_CALL_USD_CENTS);
        return { ...forecast, subjectType: 'project', subjectId: ctx.projectId };
      }
    }

    return assessPaceStatistically(ctx);
  }

  async #computePrBacklogForecast(ctx: ProjectForecastContext, aiAvailable: boolean): Promise<Forecast> {
    const { aiGate, insightsRepo } = this.deps;

    if (aiAvailable) {
      const template = await insightsRepo.getActivePromptTemplate('pr_backlog_forecast');
      if (template) {
        const provider = await aiGate.resolveProvider(ctx.workspaceId);
        const renderedPrompt = renderProjectForecastPrompt(template.body, ctx);
        const forecast = await provider.forecastPrBacklog(ctx, renderedPrompt);
        await aiGate.recordUsage(ctx.workspaceId, provider.getProviderKey(), ESTIMATED_COST_PER_CALL_USD_CENTS);
        return { ...forecast, subjectType: 'project', subjectId: ctx.projectId };
      }
    }

    return assessPrBacklogStatistically(ctx);
  }

  // ---------------------------------------------------------------------------
  // 'inactivity' — per active developer
  // ---------------------------------------------------------------------------

  async #generateDeveloperInactivityForecasts(workspaceId: WorkspaceId, weekStart: string, aiAvailable: boolean): Promise<number> {
    const { forecastsRepo, membershipsRepo, consentRepo, logger } = this.deps;
    let count = 0;

    const memberships = await membershipsRepo.listWithConsentForWorkspace(workspaceId);

    for (const membership of memberships) {
      if (membership.membership_status !== 'active') continue;

      try {
        const weeklyCommits = await forecastsRepo.getDeveloperWeeklyCommits(workspaceId, membership.membership_id, DEVELOPER_HISTORY_WEEKS);
        if (weeklyCommits.length < 2) continue; // need at least 2 weeks to assess a trend

        // Consent-governed naming (PRD §4.6, Rules §4.2.1): resolved ONCE,
        // before constructing the forecast context — never re-derived later.
        const consentState = await consentRepo.findByMembershipId(membership.membership_id);
        const hasNarrativeConsent = consentState?.state === 'individual_consent' && consentState.ai_narrative_consent === true;
        const subjectLabel = hasNarrativeConsent ? membership.full_name : NO_CONSENT_LABEL;

        const ctx: DeveloperForecastContext = {
          workspaceId,
          membershipId: membership.membership_id,
          subjectLabel,
          weeklyCommits,
        };

        const forecast = await this.#computeInactivityForecast(ctx, aiAvailable);
        await forecastsRepo.upsertForecast({
          workspaceId,
          kind: 'inactivity',
          subjectType: 'developer',
          subjectId: membership.membership_id,
          result: forecast,
          confidence: forecast.confidence,
        });
        count++;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        logger.error('ai.forecast: developer inactivity forecast failed', { workspaceId, weekStart, membershipId: membership.membership_id, error: msg });
      }
    }

    return count;
  }

  async #computeInactivityForecast(ctx: DeveloperForecastContext, aiAvailable: boolean): Promise<Forecast> {
    const { aiGate, insightsRepo } = this.deps;

    if (aiAvailable) {
      const template = await insightsRepo.getActivePromptTemplate('inactivity_forecast');
      if (template) {
        const provider = await aiGate.resolveProvider(ctx.workspaceId);
        const renderedPrompt = renderDeveloperForecastPrompt(template.body, ctx);
        const forecast = await provider.forecastDeveloperInactivity(ctx, renderedPrompt);
        await aiGate.recordUsage(ctx.workspaceId, provider.getProviderKey(), ESTIMATED_COST_PER_CALL_USD_CENTS);
        return {
          ...forecast,
          subjectType: 'developer',
          subjectId: ctx.membershipId,
          inactivity: forecast.inactivity
            ? { ...forecast.inactivity, subjectLabel: ctx.subjectLabel }
            : undefined,
        };
      }
    }

    return assessInactivityStatistically({
      workspaceId: ctx.workspaceId,
      membershipId: ctx.membershipId,
      subjectLabel: ctx.subjectLabel,
      weeklyCommits: ctx.weeklyCommits,
    });
  }
}

// ---------------------------------------------------------------------------
// Prompt rendering (Rules §9.5 — no inline prompt literals)
// ---------------------------------------------------------------------------

function renderProjectForecastPrompt(template: string, ctx: ProjectForecastContext): string {
  return template
    .replace('{{projectName}}', ctx.projectName)
    .replace(/\{\{weeklyVelocity\}\}/g, JSON.stringify(ctx.weeklyVelocity))
    .replace(/\{\{weeklyPrFlow\}\}/g, JSON.stringify(ctx.weeklyPrFlow));
}

function renderDeveloperForecastPrompt(template: string, ctx: DeveloperForecastContext): string {
  return template
    .replace(/\{\{developerLabel\}\}/g, ctx.subjectLabel)
    .replace('{{weeklyCommits}}', JSON.stringify(ctx.weeklyCommits));
}
