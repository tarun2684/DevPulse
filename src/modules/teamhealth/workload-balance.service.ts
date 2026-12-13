/**
 * workload-balance.service.ts — Module 15.4 Workload Balance Insights.
 *
 * Generates a single AI-composed team-level workload observation per workspace
 * per week. Key invariants:
 *
 *   • ONLY aggregate data (team_aggregates + project concentration indices)
 *     is passed to the LLM — no individual developer names, IDs, or
 *     dev_daily_aggregates rows ever reach the prompt (PRD §15.4 / Rules §9.8).
 *
 *   • Tone guardrail is a WORKLOAD-SPECIFIC extended version: all standard
 *     punitive patterns plus additional phrases that could single out an
 *     individual in a workload context ("one developer is carrying the team",
 *     "overworked", "not contributing", "coasting").  On failure: regenerate
 *     up to MAX_RETRIES times, then DROP the insight (do NOT persist a
 *     guardrail-failing body).
 *
 *   • Growth plan only. Starter and Free workspaces return early without
 *     an LLM call.
 *
 *   • Idempotent: the worker's jobId includes (workspaceId, periodStart) so
 *     replaying a week produces at most one new insight row (the insights
 *     table has no unique constraint here, but the worker's stable jobId
 *     prevents double-firing per Rules §12.8).
 *
 * Rules §7.7 — services orchestrate repositories, no SQL.
 * Rules §9.1 — all LLM calls via LLMProvider interface.
 * Rules §9.6 — tone guardrail checked before any persistence.
 * Rules §9.8 — no individual data in LLM prompt.
 */

import { passesToneGuardrail } from '../ai/tone-guardrail.js';
import type { WorkloadBalanceRepository, WorkloadInputs } from './workload-balance.repository.js';
import type { InsightsRepository }  from '../ai/insights.repository.js';
import type { AiGateService }       from '../ai/ai-gate.service.js';
import type { WorkspaceId }         from '../../shared/types/branded.js';
import type { TeamInsightContext }   from '../ai/llm-provider.interface.js';

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

/** Maximum LLM retries when the tone guardrail fires. */
const MAX_RETRIES = 2;

/** Estimated LLM cost per weekly workload call (USD cents). */
const ESTIMATED_COST_USD_CENTS = 2;

// Workload-specific blacklist patterns (extends the shared tone-guardrail set).
const WORKLOAD_BLACKLIST: RegExp[] = [
  /\b(overwork\w*|burned?\s+out|burn-?out)\b/i,
  /\b(not\s+contributing|failing\s+to\s+contribute|contributing\s+little)\b/i,
  /\b(coasting|slacking\s+off|taking\s+it\s+easy)\b/i,
  /\b(carrying\s+the\s+team|carrying\s+everyone|carrying\s+the\s+load)\b/i,
  /\b(sole\s+contributor|only\s+contributor|single\s+contributor|one\s+person\s+doing)\b/i,
  /\b(he|she|they|his|her|their)\b/i,  // individual pronouns (team context only)
];

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface WorkloadAssessResult {
  status:          'generated' | 'skipped_no_data' | 'skipped_plan' | 'skipped_guardrail' | 'skipped_ai_disabled';
  insightId?:      string;
}

export interface WorkloadBalanceServiceDeps {
  workloadRepo: WorkloadBalanceRepository;
  insightsRepo: InsightsRepository;
  aiGate:       AiGateService;
  logger: {
    info:  (m: string, ctx?: object) => void;
    warn:  (m: string, ctx?: object) => void;
    error: (m: string, ctx?: object) => void;
  };
}

// ---------------------------------------------------------------------------
// Service
// ---------------------------------------------------------------------------

export class WorkloadBalanceService {
  constructor(private readonly deps: WorkloadBalanceServiceDeps) {}

  /**
   * Generate (or skip) the workload_balance insight for `workspaceId` over
   * the 4 weeks ending on `periodStart`.
   *
   * @example
   * const result = await service.assess(wsId, '2026-07-14');
   * // => { status: 'generated', insightId: 'abc...' }
   */
  async assess(workspaceId: WorkspaceId, periodStart: string): Promise<WorkloadAssessResult> {
    const { workloadRepo, insightsRepo, aiGate, logger } = this.deps;
    const ctx = { workspaceId, periodStart };

    // ── 1. Plan gate (Growth only) ─────────────────────────────────────────
    try {
      await aiGate.assertInsightScopeAllowed(workspaceId, 'workload_balance');
    } catch {
      logger.info('workload-balance: skipped — not on Growth plan', ctx);
      return { status: 'skipped_plan' };
    }

    // ── 2. AI availability (AI disabled or cost cap exceeded) ──────────────
    try {
      await aiGate.assertAiAvailable(workspaceId);
    } catch {
      logger.info('workload-balance: skipped — AI unavailable', ctx);
      return { status: 'skipped_ai_disabled' };
    }

    // ── 3. Fetch aggregate inputs (no individual data) ────────────────────
    const inputs = await workloadRepo.findWorkloadInputs(workspaceId, periodStart);
    if (inputs.weeklyAggregates.length === 0) {
      logger.info('workload-balance: skipped — no team aggregate data in window', ctx);
      return { status: 'skipped_no_data' };
    }

    // ── 4. Load prompt template ───────────────────────────────────────────
    const template = await insightsRepo.getActivePromptTemplate('workload_balance');
    if (!template) {
      logger.warn('workload-balance: no active workload_balance prompt template', ctx);
      return { status: 'skipped_no_data' };
    }

    // ── 5. Build LLM context (aggregate only — no individual data) ────────
    const llmContext = buildLlmContext(inputs);
    const renderedPrompt = renderWorkloadPrompt(template.body, llmContext);

    // ── 6. Call LLM with workload-specific guardrail + retry loop ─────────
    const provider = await aiGate.resolveProvider(workspaceId);

    // Build TeamInsightContext with workload-specific weekly aggregates only.
    // dailyAggregates is empty — the workload prompt uses weeklyAggregates.
    // sensitivity is hardcoded 'standard' (workload observation is always
    // computed on the standard threshold — it's a weekly strategic signal,
    // not a daily drill-down with a conservative option).
    const teamCtx: TeamInsightContext = {
      workspaceId,
      dailyAggregates: [],
      weeklyAggregates: llmContext.weeklyAggregates.map((r) => ({
        weekStart:          r.weekStart,
        weekEnd:            r.weekStart,   // period boundary; only start is available
        totalCommits:       r.totalCommits,
        totalLinesChanged:  0,             // not needed for workload prompt
        busFactor:          r.busFactor ?? 0,
        collaborationDensity: r.collaborationDensity ?? 0,
        prMergeRate:        r.prMergeRate ?? 0,
        avgPrCycleTimeHours: r.avgPrCycleTimeHours,
      })),
      sensitivity: 'standard',
    };

    let body: string | null = null;
    let confidence: 'high' | 'medium' | 'low' = 'low';

    for (let attempt = 0; attempt <= MAX_RETRIES; attempt += 1) {
      const prompt = attempt === 0
        ? renderedPrompt
        : buildStricterWorkloadPrompt(renderedPrompt, attempt);

      let candidates: Awaited<ReturnType<typeof provider.generateTeamInsight>>;
      try {
        candidates = await provider.generateTeamInsight(teamCtx, prompt);
      } catch (err) {
        logger.warn('workload-balance: LLM call failed', { ...ctx, attempt, error: String(err) });
        break;
      }

      // The workload_balance prompt instructs the model to return exactly one
      // insight with type='workload_balance'. Take the first matching body.
      const candidate = candidates.find((c) => c.body.length > 0);
      if (!candidate) {
        // Model returned empty array — no meaningful signal.
        break;
      }

      if (!passesWorkloadGuardrail(candidate.body)) {
        logger.warn('workload-balance: tone guardrail failed', { ...ctx, attempt, body: candidate.body });
        if (attempt === MAX_RETRIES) {
          logger.warn('workload-balance: dropping insight after max retries', ctx);
          await aiGate.recordUsage(workspaceId, provider.getProviderKey(), ESTIMATED_COST_USD_CENTS);
          return { status: 'skipped_guardrail' };
        }
        continue;
      }

      body       = candidate.body;
      confidence = candidate.confidence;
      break;
    }

    await aiGate.recordUsage(workspaceId, provider.getProviderKey(), ESTIMATED_COST_USD_CENTS);

    if (!body) {
      logger.info('workload-balance: no observation generated (empty body)', ctx);
      return { status: 'skipped_no_data' };
    }

    // ── 7. Persist to insights table ──────────────────────────────────────
    const sourceDataRef = {
      metricKey: 'workload_balance',
      periodStart,
      periodEnd: periodStart,
      value: {
        weeklyAggregateCount: inputs.weeklyAggregates.length,
        projectConcentrationCount: inputs.projectConcentrations.length,
        // Store aggregate-level metrics only — no individual membership IDs.
        weeklyAggregates: inputs.weeklyAggregates.map((r) => ({
        period_start:             r.period_start,
        total_commits:            r.total_commits,
        active_members_count:     r.active_members_count,
        inactive_members_count:   r.inactive_members_count,
        bus_factor:               r.bus_factor,
        collaboration_density:    r.collaboration_density,
        avg_pr_cycle_time_seconds: r.avg_pr_cycle_time_seconds,
        pr_merge_rate:            r.pr_merge_rate,
        })),
        projectConcentrations: inputs.projectConcentrations.map((r) => ({
        project_name:       r.project_name,
        concentration_index: r.concentration_index,
        period_start:        r.period_start,
        })),
      },
    };

    const row = await insightsRepo.insertInsight({
      workspaceId,
      subjectType:     'team',
      subjectId:       workspaceId,
      periodDate:      periodStart,
      type:            'workload_balance',
      severity:        'info',
      body,
      confidence,
      sourceDataRef,
      promptKey:       'workload_balance',
      promptVersion:   template.version,
      isAggregateOnly: false,
    });

    logger.info('workload-balance: insight persisted', { ...ctx, insightId: row.id });
    return { status: 'generated', insightId: row.id };
  }
}

// ---------------------------------------------------------------------------
// Private helpers
// ---------------------------------------------------------------------------

interface WorkloadLlmContext {
  weeklyAggregates:    Array<{
    weekStart:               string;
    totalCommits:            number;
    activeMembersCount:      number;
    inactiveMembersCount:    number;
    busFactor:               number | null;
    collaborationDensity:    number | null;
    avgPrCycleTimeHours:     number | null;
    prMergeRate:             number | null;
  }>;
  projectConcentrations: Array<{ projectName: string; concentrationIndex: number }>;
  utilisationRatios:     Array<{ weekStart: string; ratio: number | null }>;
  prCycleTimeTrend:      Array<{ weekStart: string; avgHours: number | null }>;
}

function buildLlmContext(inputs: WorkloadInputs): WorkloadLlmContext {
  const weekly = inputs.weeklyAggregates.map((r) => {
    const total = r.active_members_count + r.inactive_members_count;
    return {
      weekStart:            r.period_start,
      totalCommits:         r.total_commits,
      activeMembersCount:   r.active_members_count,
      inactiveMembersCount: r.inactive_members_count,
      busFactor:            r.bus_factor,
      collaborationDensity: r.collaboration_density,
      avgPrCycleTimeHours:  r.avg_pr_cycle_time_seconds != null
        ? Math.round((r.avg_pr_cycle_time_seconds / 3600) * 100) / 100
        : null,
      prMergeRate: r.pr_merge_rate,
    };
  });

  const utilisationRatios = inputs.weeklyAggregates.map((r) => {
    const total = r.active_members_count + r.inactive_members_count;
    return {
      weekStart: r.period_start,
      ratio:     total > 0 ? Math.round((r.active_members_count / total) * 100) / 100 : null,
    };
  });

  const prCycleTimeTrend = inputs.weeklyAggregates.map((r) => ({
    weekStart: r.period_start,
    avgHours:  r.avg_pr_cycle_time_seconds != null
      ? Math.round((r.avg_pr_cycle_time_seconds / 3600) * 100) / 100
      : null,
  }));

  const projectConcentrations = inputs.projectConcentrations.map((r) => ({
    projectName:        r.project_name,
    concentrationIndex: r.concentration_index,
  }));

  return { weeklyAggregates: weekly, projectConcentrations, utilisationRatios, prCycleTimeTrend };
}

function renderWorkloadPrompt(template: string, ctx: WorkloadLlmContext): string {
  return template
    .replace('{{weeklyAggregates}}',    JSON.stringify(ctx.weeklyAggregates))
    .replace('{{projectConcentrations}}', JSON.stringify(ctx.projectConcentrations))
    .replace('{{utilisationRatio}}',    JSON.stringify(ctx.utilisationRatios))
    .replace('{{prCycleTimeTrend}}',    JSON.stringify(ctx.prCycleTimeTrend));
}

function buildStricterWorkloadPrompt(original: string, attempt: number): string {
  return `${original}\n\nIMPORTANT (retry ${attempt}/${MAX_RETRIES}): Your previous response violated the tone rules. It referenced an individual, used a personal pronoun, or contained language that could single out a team member. Rewrite using ONLY team-level language ("the team", "the workload"). If you cannot produce a team-framed observation within the rules, respond with { "body": null, "confidence": "low" }.`;
}

/**
 * Workload-specific tone guardrail: applies the shared guardrail patterns
 * PLUS the additional workload blacklist that catches pronouns and phrases
 * that could implicitly single out a developer.
 */
function passesWorkloadGuardrail(body: string): boolean {
  const shared = passesToneGuardrail(body);
  if (!shared.passed) return false;

  for (const pattern of WORKLOAD_BLACKLIST) {
    if (pattern.test(body)) return false;
  }
  return true;
}
