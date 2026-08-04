/**
 * daily-insights.service.ts — Module 4.2 Daily Insight Generation orchestration.
 *
 * Entry point: generateForWorkspaceAndDate(workspaceId, periodDate). Called by
 * the ai.daily_insights BullMQ worker after Module 3 daily metrics complete
 * for a workspace/date (recompute-team-aggregate.worker.ts daily handler).
 *
 * Flow (PRD §4.2):
 *   1. assertAiAvailable — AI_DISABLED (outage/cost-cap) → mark run 'skipped',
 *      return without throwing (Rules §9.11 — never blocks daily metrics).
 *   2. Team-level insights — always generated (all plans).
 *   3. Project-level insights — Starter and Growth plans (team-level signal,
 *      assertInsightScopeAllowed). concentration_risk additionally resolves
 *      the top contributor's consent state to decide whether to name them
 *      or redact to "one developer" (PRD §4.4).
 *   4. Developer-level insights — Growth plan only. For each developer with
 *      >= 3 active days in the trailing window, up to 3 insights covering
 *      the PRD §4.3 categories (recognition, pattern, commit_quality,
 *      collaboration, anomaly):
 *        - ConsentGuard-equivalent check via ConsentRepository BEFORE
 *          composing the prompt: ai_narrative_consent granted → named,
 *          full insight (is_aggregate_only = false). Otherwise the insight
 *          is still generated but persisted with is_aggregate_only = true
 *          and a redacted developerLabel — never surfaced by name to managers.
 *   5. Every insight body passes the tone guardrail (regex + heuristic);
 *      on failure, regenerate with a stricter prompt up to 2 retries, then
 *      drop that insight (not the whole run).
 *   6. Persist insights + mark run 'complete' with the count generated.
 *
 * AI provider outage during generation (not just at the gate): caught
 * per-subject-type, logged, and that subject type's insights are skipped —
 * the run still completes with whatever succeeded, never throws.
 */

import type { WorkspaceId, MembershipId } from '../../shared/types/branded.js';
import type { ProjectId } from '../projects/projects.repository.js';
import type { DatabaseTransaction } from '../../shared/db/types.js';
import { AppError } from '../../shared/errors/codes.js';
import type { AiGateService } from './ai-gate.service.js';
import type { ConsentRepository } from '../consent/consent.repository.js';
import type { DevDailyAggregatesRepository } from '../metrics/dev-daily-aggregates.repository.js';
import type { ProjectAggregatesRepository } from '../metrics/project-aggregates.repository.js';
import type { TeamAggregatesRepository } from '../metrics/team-aggregates.repository.js';
import type { CommitContextScoreRepository } from '../metrics/commit-context-score.repository.js';
import type { WorkspacesRepository } from '../workspaces/workspaces.repository.js';
import type { HolidayCalendarRepository } from '../report-schedule/holiday-calendar.repository.js';
import type { LeaveEntriesRepository } from '../report-schedule/leave-entries.repository.js';
import {
  InsightsRepository,
  type InsertInsightInput,
  type InsightSubjectType,
} from './insights.repository.js';
import { passesToneGuardrail } from './tone-guardrail.js';
import type {
  Insight,
  DeveloperInsightContext,
  ProjectInsightContext,
  TeamInsightContext,
  IntentTag,
} from './llm-provider.interface.js';

/** Trailing window length (days, inclusive) for developer/project/team insight context. */
const WINDOW_DAYS = 14;
/** Minimum active days in the window for a developer to be eligible (PRD §4.2 explicit rule). */
const MIN_ACTIVE_DAYS = 3;
/** Max insights persisted per subject per run (prompt response shape, PRD §4.2). */
const MAX_INSIGHTS_PER_SUBJECT = 3;
/** Tone guardrail retries before an insight is dropped (PRD §4.2 explicit rule). */
const MAX_TONE_RETRIES = 2;
/** Trailing weekly aggregates included for team insight velocity_trend / pr_health_summary (PRD §4.5). */
const WEEKLY_TREND_WEEKS = 8;
/** concentration_index threshold (%) above which concentration_risk is surfaced (PRD §4.4). */
const CONCENTRATION_RISK_THRESHOLD_PCT = 80;
/** PRs open beyond this many hours with no review activity are flagged as pr_bottleneck (PRD §4.4, Module 8 default). */
const PR_BOTTLENECK_THRESHOLD_HOURS = 72;
/** Lookback for "recently generated insights" passed to the LLM to avoid repetition. */
const RECENT_INSIGHTS_LOOKBACK_DAYS = 14;
/** Minimum share of window commits that are late-night/weekend to surface the "pattern" insight (PRD §4.3). */
const PATTERN_SHARE_THRESHOLD = 0.3;
/** Working days of inactivity (after a previously active day) that trigger the "anomaly" insight (PRD §4.3). */
const ANOMALY_INACTIVE_WORKING_DAYS_THRESHOLD = 2;
/** Per-call estimated cost recorded against the workspace's daily cost cap (Rules §9.10). */
const ESTIMATED_COST_PER_CALL_USD_CENTS = 1;

const EMPTY_INTENT_DISTRIBUTION: Record<IntentTag, number> = {
  feature: 0, bugfix: 0, refactor: 0, test: 0, docs: 0, chore: 0,
};

export interface DailyInsightsServiceDeps {
  insightsRepo:        InsightsRepository;
  aiGate:              AiGateService;
  consentRepo:         ConsentRepository;
  devDailyRepo:        DevDailyAggregatesRepository;
  projectAggRepo:      ProjectAggregatesRepository;
  teamAggRepo:         TeamAggregatesRepository;
  commitContextRepo:   CommitContextScoreRepository;
  workspacesRepo:      WorkspacesRepository;
  holidayCalendarRepo: HolidayCalendarRepository;
  leaveEntriesRepo:    LeaveEntriesRepository;
  withTx:              DatabaseTransaction;
  insightSensitivity:  (workspaceId: WorkspaceId) => Promise<'conservative' | 'standard'>;
  logger: {
    info:  (m: string, ctx?: object) => void;
    warn:  (m: string, ctx?: object) => void;
    error: (m: string, ctx?: object) => void;
  };
}

export interface GenerateInsightsResult {
  status: 'complete' | 'skipped';
  skipReason?: string;
  insightsGenerated: number;
}

export class DailyInsightsService {
  constructor(private readonly deps: DailyInsightsServiceDeps) {}

  /**
   * @example
   * const result = await service.generateForWorkspaceAndDate(workspaceId, '2026-06-12');
   * // => { status: 'complete', insightsGenerated: 5 }
   */
  async generateForWorkspaceAndDate(workspaceId: WorkspaceId, periodDate: string): Promise<GenerateInsightsResult> {
    const { insightsRepo, aiGate, logger } = this.deps;

    await insightsRepo.startRun(workspaceId, periodDate);

    // --- Outage / cost-cap gate (Rules §9.11) -------------------------------
    try {
      await aiGate.assertAiAvailable(workspaceId);
    } catch (err) {
      const reason = err instanceof AppError ? String(err.details?.reason ?? err.code) : 'ai_unavailable';
      await insightsRepo.skipRun(workspaceId, periodDate, reason);
      logger.warn('ai.daily_insights: skipped — AI unavailable', { workspaceId, periodDate, reason });
      return { status: 'skipped', skipReason: reason, insightsGenerated: 0 };
    }

    const sensitivity = await this.deps.insightSensitivity(workspaceId);
    const fromDate = shiftDate(periodDate, -(WINDOW_DAYS - 1));

    let generated = 0;

    // --- Team-level (always allowed) ---------------------------------------
    generated += await this.#generateTeamInsights(workspaceId, periodDate, fromDate, sensitivity);

    // --- Project-level (Starter and Growth) ---------------------------------
    generated += await this.#generateProjectInsights(workspaceId, periodDate, fromDate, sensitivity);

    // --- Developer-level (Growth only) ---------------------------------------
    generated += await this.#generateDeveloperInsights(workspaceId, periodDate, fromDate, sensitivity);

    await insightsRepo.completeRun(workspaceId, periodDate, generated);
    logger.info('ai.daily_insights: complete', { workspaceId, periodDate, insightsGenerated: generated });

    return { status: 'complete', insightsGenerated: generated };
  }

  // ---------------------------------------------------------------------------
  // Team-level
  // ---------------------------------------------------------------------------

  async #generateTeamInsights(
    workspaceId: WorkspaceId,
    periodDate: string,
    fromDate: string,
    sensitivity: 'conservative' | 'standard',
  ): Promise<number> {
    const { insightsRepo, aiGate, teamAggRepo, logger } = this.deps;

    try {
      const dailyRows = await teamAggRepo.listForWorkspace(workspaceId, {
        periodType: 'daily', fromPeriodStart: fromDate, toPeriodStart: periodDate, pageSize: WINDOW_DAYS,
      });
      if (dailyRows.length === 0) return 0;

      const ordered = [...dailyRows].sort((a, b) => a.period_start.localeCompare(b.period_start));

      const weeklyRows = await teamAggRepo.listForWorkspace(workspaceId, {
        periodType: 'weekly', toPeriodStart: periodDate, pageSize: WEEKLY_TREND_WEEKS,
      });
      const orderedWeekly = [...weeklyRows].sort((a, b) => a.period_start.localeCompare(b.period_start));

      const ctx: TeamInsightContext = {
        workspaceId,
        dailyAggregates: ordered.map((r) => ({
          date: r.period_start,
          totalCommits: r.total_commits,
          totalLinesChanged: r.total_lines_changed,
          activeMembers: r.active_members_count,
          inactiveMembers: r.inactive_members_count,
          busFactor: r.bus_factor ?? 0,
          collaborationDensity: r.collaboration_density ?? 0,
          prMergeRate: r.pr_merge_rate ?? 0,
          avgPrCycleTimeHours: r.avg_pr_cycle_time_seconds != null ? r.avg_pr_cycle_time_seconds / 3600 : null,
        })),
        weeklyAggregates: orderedWeekly.map((r) => ({
          weekStart: r.period_start,
          weekEnd: r.period_end,
          totalCommits: r.total_commits,
          totalLinesChanged: r.total_lines_changed,
          busFactor: r.bus_factor ?? 0,
          collaborationDensity: r.collaboration_density ?? 0,
          prMergeRate: r.pr_merge_rate ?? 0,
          avgPrCycleTimeHours: r.avg_pr_cycle_time_seconds != null ? r.avg_pr_cycle_time_seconds / 3600 : null,
        })),
        sensitivity,
      };

      const provider = await aiGate.resolveProvider(workspaceId);
      const template = await insightsRepo.getActivePromptTemplate('team_insight');
      if (!template) {
        logger.warn('ai.daily_insights: no active team_insight prompt template', { workspaceId });
        return 0;
      }

      const renderedPrompt = renderTeamPrompt(template.body, ctx);
      const insights = await this.#generateWithToneRetries(
        () => provider.generateTeamInsight(ctx, renderedPrompt),
        renderedPrompt,
        (stricter) => provider.generateTeamInsight(ctx, stricter),
      );
      await aiGate.recordUsage(workspaceId, provider.getProviderKey(), ESTIMATED_COST_PER_CALL_USD_CENTS);

      let count = 0;
      for (const insight of insights.slice(0, MAX_INSIGHTS_PER_SUBJECT)) {
        await insightsRepo.insertInsight({
          workspaceId,
          subjectType: 'team',
          subjectId: workspaceId,
          periodDate,
          type: insight.type,
          severity: insight.severity,
          body: insight.body,
          confidence: insight.confidence,
          sourceDataRef: insight.sourceDataRef,
          promptKey: 'team_insight',
          promptVersion: template.version,
          isAggregateOnly: false,
        });
        count += 1;
      }
      return count;
    } catch (err) {
      logger.error('ai.daily_insights: team insight generation failed', {
        workspaceId, periodDate, error: err instanceof Error ? err.message : String(err),
      });
      return 0;
    }
  }

  // ---------------------------------------------------------------------------
  // Project-level (Starter and Growth — team-level signal, PRD §4.4)
  // ---------------------------------------------------------------------------

  async #generateProjectInsights(
    workspaceId: WorkspaceId,
    periodDate: string,
    fromDate: string,
    sensitivity: 'conservative' | 'standard',
  ): Promise<number> {
    const { insightsRepo, aiGate, consentRepo, projectAggRepo, logger } = this.deps;

    try {
      await aiGate.assertInsightScopeAllowed(workspaceId, 'project');
    } catch (err) {
      if (err instanceof AppError && err.code === 'AI_FEATURE_NOT_IN_PLAN') return 0;
      throw err;
    }

    let total = 0;
    try {
      const projects = await insightsRepo.findActiveProjects(workspaceId);
      const provider = await aiGate.resolveProvider(workspaceId);
      const template = await insightsRepo.getActivePromptTemplate('project_insight');
      if (!template) {
        logger.warn('ai.daily_insights: no active project_insight prompt template', { workspaceId });
        return 0;
      }

      for (const project of projects) {
        const dailyRows = await projectAggRepo.listForProject(workspaceId, project.project_id, {
          periodType: 'daily', fromPeriodStart: fromDate, toPeriodStart: periodDate, pageSize: WINDOW_DAYS,
        });
        if (dailyRows.length === 0) continue;

        const ordered = [...dailyRows].sort((a, b) => a.period_start.localeCompare(b.period_start));

        const weeklyRows = await projectAggRepo.listForProject(workspaceId, project.project_id, {
          periodType: 'weekly', toPeriodStart: periodDate, pageSize: WEEKLY_TREND_WEEKS,
        });
        const orderedWeekly = [...weeklyRows].sort((a, b) => a.period_start.localeCompare(b.period_start));

        // concentration_risk attribution (PRD §4.4): only resolved when the
        // latest period's concentration_index exceeds the threshold. The
        // resolved membershipId/fullName are used ONLY to build the
        // consent-redacted contributorLabel below — never persisted.
        const latest = ordered.at(-1);
        let concentrationRisk: ProjectInsightContext['concentrationRisk'] = null;
        if (latest && (latest.concentration_index ?? 0) > CONCENTRATION_RISK_THRESHOLD_PCT) {
          const topContributor = await projectAggRepo.findTopContributor(
            workspaceId, project.project_id, latest.period_start, latest.period_end, 'UTC',
          );
          if (topContributor) {
            const consentState = await consentRepo.findByMembershipId(topContributor.membershipId);
            const hasNarrativeConsent =
              consentState?.state === 'individual_consent' && consentState.ai_narrative_consent === true;
            concentrationRisk = {
              contributorLabel: hasNarrativeConsent ? topContributor.fullName : 'one developer',
              concentrationPct: latest.concentration_index!,
              periodStart: latest.period_start,
              periodEnd: latest.period_end,
            };
          }
        }

        const stalePrs = await insightsRepo.findStalePullRequests(
          workspaceId, project.project_id, PR_BOTTLENECK_THRESHOLD_HOURS,
        );

        const ctx: ProjectInsightContext = {
          workspaceId,
          projectName: project.name,
          dailyAggregates: ordered.map((r) => ({
            date: r.period_start,
            commits: r.total_commits,
            linesChanged: r.total_lines_changed,
            activeContributors: r.active_contributors,
            prsOpened: r.prs_opened,
            prsMerged: r.prs_merged,
            prsClosed: r.prs_closed,
            branchesCreated: 0,
            concentrationIndex: r.concentration_index ?? 0,
          })),
          prCycleTimeTrend: ordered.map((r) => ({
            date: r.period_start,
            avgCycleTimeHours: r.avg_pr_cycle_time_seconds != null ? r.avg_pr_cycle_time_seconds / 3600 : null,
          })),
          weeklyAggregates: orderedWeekly.map((r) => ({
            weekStart: r.period_start,
            weekEnd: r.period_end,
            totalCommits: r.total_commits,
          })),
          concentrationRisk,
          prBottlenecks: stalePrs.map((pr) => ({
            prId: pr.id,
            title: pr.title,
            openedAt: pr.opened_at.toISOString(),
            ageHours: pr.age_hours,
          })),
          sensitivity,
        };

        const renderedPrompt = renderProjectPrompt(template.body, ctx);
        const insights = await this.#generateWithToneRetries(
          () => provider.generateProjectInsight(ctx, renderedPrompt),
          renderedPrompt,
          (stricter) => provider.generateProjectInsight(ctx, stricter),
        );
        await aiGate.recordUsage(workspaceId, provider.getProviderKey(), ESTIMATED_COST_PER_CALL_USD_CENTS);

        for (const insight of insights.slice(0, MAX_INSIGHTS_PER_SUBJECT)) {
          await insightsRepo.insertInsight({
            workspaceId,
            subjectType: 'project',
            subjectId: project.project_id,
            periodDate,
            type: insight.type,
            severity: insight.severity,
            body: insight.body,
            confidence: insight.confidence,
            sourceDataRef: insight.sourceDataRef,
            promptKey: 'project_insight',
            promptVersion: template.version,
            isAggregateOnly: false,
          });
          total += 1;
        }
      }
    } catch (err) {
      logger.error('ai.daily_insights: project insight generation failed', {
        workspaceId, periodDate, error: err instanceof Error ? err.message : String(err),
      });
    }
    return total;
  }

  // ---------------------------------------------------------------------------
  // Developer-level (Growth plan only)
  // ---------------------------------------------------------------------------

  async #generateDeveloperInsights(
    workspaceId: WorkspaceId,
    periodDate: string,
    fromDate: string,
    sensitivity: 'conservative' | 'standard',
  ): Promise<number> {
    const {
      insightsRepo, aiGate, consentRepo, devDailyRepo, commitContextRepo,
      workspacesRepo, holidayCalendarRepo, leaveEntriesRepo, logger,
    } = this.deps;

    try {
      await aiGate.assertInsightScopeAllowed(workspaceId, 'developer');
    } catch (err) {
      if (err instanceof AppError && err.code === 'AI_FEATURE_NOT_IN_PLAN') return 0;
      throw err;
    }

    let total = 0;
    try {
      const eligible = await insightsRepo.findEligibleDevelopers(workspaceId, fromDate, periodDate, MIN_ACTIVE_DAYS);
      if (eligible.length === 0) return 0;

      const provider = await aiGate.resolveProvider(workspaceId);
      const template = await insightsRepo.getActivePromptTemplate('developer_insight');
      if (!template) {
        logger.warn('ai.daily_insights: no active developer_insight prompt template', { workspaceId });
        return 0;
      }

      const workspace = await workspacesRepo.findById(workspaceId);
      const workingDays = new Set(workspace?.working_days ?? [1, 2, 3, 4, 5]);
      const holidayDates = new Set(await holidayCalendarRepo.listDatesForWorkspace(workspaceId));

      for (const dev of eligible) {
        // Consent guard BEFORE composing the prompt (PRD §4.2 explicit rule):
        // ai_narrative_consent granted -> named, full insight.
        // Otherwise -> generated but persisted as is_aggregate_only, never by name.
        const consentState = await consentRepo.findByMembershipId(dev.membership_id);
        const hasNarrativeConsent =
          consentState?.state === 'individual_consent' && consentState.ai_narrative_consent === true;

        const developerLabel = hasNarrativeConsent ? dev.full_name : `developer_${dev.membership_id.slice(0, 8)}`;

        const dailyRows = await devDailyRepo.listForMembership(workspaceId, dev.membership_id, {
          fromDate, toDate: periodDate, pageSize: WINDOW_DAYS,
        });
        if (dailyRows.length === 0) continue;

        const ordered = [...dailyRows].sort((a, b) => a.date.localeCompare(b.date));

        const scoreRows = await Promise.all(
          ordered.map((r) => commitContextRepo.findByMembershipAndDate(workspaceId, dev.membership_id, r.date)),
        );

        const recentInsightBodies = await insightsRepo.recentBodiesForSubject(
          workspaceId, 'developer', dev.membership_id, RECENT_INSIGHTS_LOOKBACK_DAYS,
        );

        // pattern (PRD §4.3): late-night / weekend commit share over the window.
        const lnwStats = await devDailyRepo.getLateNightWeekendStats(
          workspaceId, dev.membership_id, fromDate, periodDate,
        );
        const lateNightWeekendStats: DeveloperInsightContext['lateNightWeekendStats'] =
          lnwStats.totalCommits > 0
          && (lnwStats.lateNightCommits + lnwStats.weekendCommits) / lnwStats.totalCommits >= PATTERN_SHARE_THRESHOLD
            ? { ...lnwStats, periodStart: fromDate, periodEnd: periodDate }
            : null;

        // collaboration (PRD §4.3): PRs authored vs reviewed over the window.
        const prsAuthored = ordered.reduce((sum, r) => sum + r.prs_opened, 0);
        const prsReviewed = ordered.reduce((sum, r) => sum + r.reviews_submitted, 0);
        const collaborationStats: DeveloperInsightContext['collaborationStats'] =
          (prsAuthored > 0 || prsReviewed > 0)
            ? { prsAuthored, prsReviewed, periodStart: fromDate, periodEnd: periodDate }
            : null;

        // anomaly (PRD §4.3): 2+ working days inactive after a previously active day.
        const inactivityFlag = await this.#computeInactivityFlag(
          workspaceId, dev.membership_id, ordered, periodDate, workingDays, holidayDates, leaveEntriesRepo,
        );

        const ctx: DeveloperInsightContext = {
          workspaceId,
          developerLabel,
          dailyAggregates: ordered.map((r) => ({
            date: r.date,
            commits: r.total_commits,
            linesAdded: r.lines_added,
            linesRemoved: r.lines_removed,
            filesTouched: r.files_touched,
            prsOpened: r.prs_opened,
            prsMerged: r.prs_merged,
            prsReviewed: r.reviews_submitted,
            avgMessageLength: r.avg_commit_message_length ?? 0,
            intentDistribution: { ...EMPTY_INTENT_DISTRIBUTION, ...(r.intent_distribution as Partial<Record<IntentTag, number>>) },
          })),
          commitContextScoreTrend: ordered.map((r, i) => ({
            date: r.date,
            score: scoreRows[i]?.score ?? null,
            messageQuality: scoreRows[i]?.message_quality ?? null,
          })),
          lateNightWeekendStats,
          collaborationStats,
          inactivityFlag,
          recentInsightBodies,
          sensitivity,
        };

        const renderedPrompt = renderDeveloperPrompt(template.body, ctx);
        const insights = await this.#generateWithToneRetries(
          () => provider.generateDeveloperInsight(ctx, renderedPrompt),
          renderedPrompt,
          (stricter) => provider.generateDeveloperInsight(ctx, stricter),
        );
        await aiGate.recordUsage(workspaceId, provider.getProviderKey(), ESTIMATED_COST_PER_CALL_USD_CENTS);

        for (const insight of insights.slice(0, MAX_INSIGHTS_PER_SUBJECT)) {
          await insightsRepo.insertInsight({
            workspaceId,
            subjectType: 'developer',
            subjectId: dev.membership_id,
            periodDate,
            type: insight.type,
            severity: insight.severity,
            body: insight.body,
            confidence: insight.confidence,
            sourceDataRef: insight.sourceDataRef,
            promptKey: 'developer_insight',
            promptVersion: template.version,
            isAggregateOnly: !hasNarrativeConsent,
          });
          total += 1;
        }
      }
    } catch (err) {
      logger.error('ai.daily_insights: developer insight generation failed', {
        workspaceId, periodDate, error: err instanceof Error ? err.message : String(err),
      });
    }
    return total;
  }

  // ---------------------------------------------------------------------------
  // anomaly: 2+ working days inactive after a previously active day (PRD §4.3)
  // ---------------------------------------------------------------------------

  /**
   * Walks backward from `periodDate` to find the most recent active day
   * (total_commits > 0), then counts the working days strictly between that
   * day and `periodDate` (exclusive of the active day, inclusive of
   * `periodDate`), excluding non-working days, holidays, and leave days. If
   * that count is >= ANOMALY_INACTIVE_WORKING_DAYS_THRESHOLD and `periodDate`
   * itself is a working day with zero commits, returns the inactivity flag.
   *
   * "Period of high activity" (the qualifier from PRD §4.3) is satisfied by
   * the most recent active day having commits > 0 — per product decision,
   * no rolling-average baseline is computed (kept simple, mirrors the PRD
   * flowchart's binary active/inactive check).
   */
  async #computeInactivityFlag(
    workspaceId: WorkspaceId,
    membershipId: MembershipId,
    ordered: Array<{ date: string; total_commits: number }>,
    periodDate: string,
    workingDays: Set<number>,
    holidayDates: Set<string>,
    leaveEntriesRepo: LeaveEntriesRepository,
  ): Promise<DeveloperInsightContext['inactivityFlag']> {
    const byDate = new Map(ordered.map((r) => [r.date, r.total_commits]));

    if (!isWorkingDay(periodDate, workingDays, holidayDates)) return null;
    if ((byDate.get(periodDate) ?? 0) > 0) return null;

    let lastActiveDate: string | null = null;
    for (let i = ordered.length - 1; i >= 0; i -= 1) {
      if (ordered[i]!.date !== periodDate && ordered[i]!.total_commits > 0) {
        lastActiveDate = ordered[i]!.date;
        break;
      }
    }
    if (!lastActiveDate) return null;

    let inactiveWorkingDays = 0;
    let cursor = shiftDate(lastActiveDate, 1);
    while (cursor <= periodDate) {
      if (isWorkingDay(cursor, workingDays, holidayDates) && !(await leaveEntriesRepo.isMemberOnLeave(membershipId, cursor))) {
        inactiveWorkingDays += 1;
      }
      cursor = shiftDate(cursor, 1);
    }

    if (inactiveWorkingDays < ANOMALY_INACTIVE_WORKING_DAYS_THRESHOLD) return null;

    return { inactiveWorkingDays, lastActiveDate, priorActivityLevel: 'high' };
  }

  // ---------------------------------------------------------------------------
  // Tone guardrail retry loop (PRD §4.2: up to 2 retries, then drop)
  // ---------------------------------------------------------------------------

  async #generateWithToneRetries(
    generate: () => Promise<Insight[]>,
    renderedPrompt: string,
    regenerate: (stricterPrompt: string) => Promise<Insight[]>,
  ): Promise<Insight[]> {
    let candidates = await generate();
    const accepted: Insight[] = [];
    const pending: Insight[] = [...candidates];

    for (let attempt = 0; attempt <= MAX_TONE_RETRIES; attempt += 1) {
      const failed: Insight[] = [];
      for (const insight of pending) {
        const check = passesToneGuardrail(insight.body);
        if (check.passed) {
          accepted.push(insight);
        } else {
          failed.push(insight);
        }
      }
      pending.length = 0;
      if (failed.length === 0 || attempt === MAX_TONE_RETRIES) break;

      const stricterPrompt = buildStricterPrompt(renderedPrompt, attempt + 1);
      candidates = await regenerate(stricterPrompt);
      pending.push(...candidates);
    }

    return accepted;
  }
}

// ---------------------------------------------------------------------------
// Prompt rendering helpers
// ---------------------------------------------------------------------------

function renderDeveloperPrompt(template: string, ctx: DeveloperInsightContext): string {
  return template
    .replace('{{sensitivity}}', ctx.sensitivity)
    .replace('{{developerLabel}}', ctx.developerLabel)
    .replace('{{dailyAggregates}}', JSON.stringify(ctx.dailyAggregates))
    .replace('{{commitContextScoreTrend}}', JSON.stringify(ctx.commitContextScoreTrend))
    .replace('{{lateNightWeekendStats}}', JSON.stringify(ctx.lateNightWeekendStats))
    .replace('{{collaborationStats}}', JSON.stringify(ctx.collaborationStats))
    .replace('{{inactivityFlag}}', JSON.stringify(ctx.inactivityFlag))
    .replace('{{recentInsightBodies}}', JSON.stringify(ctx.recentInsightBodies));
}

function renderProjectPrompt(template: string, ctx: ProjectInsightContext): string {
  return template
    .replace('{{sensitivity}}', ctx.sensitivity)
    .replace('{{projectName}}', ctx.projectName)
    .replace('{{dailyAggregates}}', JSON.stringify(ctx.dailyAggregates))
    .replace('{{weeklyAggregates}}', JSON.stringify(ctx.weeklyAggregates))
    .replace('{{prCycleTimeTrend}}', JSON.stringify(ctx.prCycleTimeTrend))
    .replace('{{concentrationRisk}}', JSON.stringify(ctx.concentrationRisk))
    .replace('{{prBottlenecks}}', JSON.stringify(ctx.prBottlenecks));
}

function renderTeamPrompt(template: string, ctx: TeamInsightContext): string {
  return template
    .replace('{{sensitivity}}', ctx.sensitivity)
    .replace('{{dailyAggregates}}', JSON.stringify(ctx.dailyAggregates))
    .replace('{{weeklyAggregates}}', JSON.stringify(ctx.weeklyAggregates));
}

/**
 * Appends a stricter tone instruction for retry attempts (PRD §4.2 — "failure
 * regenerates with stricter prompt up to 2 retries").
 */
function buildStricterPrompt(renderedPrompt: string, attempt: number): string {
  return `${renderedPrompt}\n\nIMPORTANT (retry ${attempt}/${MAX_TONE_RETRIES}): Your previous response violated the tone rules above — it contained punitive, ranking, or accusatory language. Regenerate, being strictly constructive and neutral. If you cannot do so within the rules, respond with an empty array: []`;
}

/**
 * Shifts an ISO date string by `days` (may be negative).
 *
 * @example
 * shiftDate('2026-06-12', -13) // => '2026-05-30'
 */
function shiftDate(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00.000Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/**
 * True if `date` is a configured working day for the workspace
 * (workspaces.working_days, ISO weekday 1=Mon..7=Sun) and not in
 * holiday_calendar.
 *
 * @example
 * isWorkingDay('2026-06-13', new Set([1,2,3,4,5]), new Set()) // => true (Saturday=6 excluded)
 */
function isWorkingDay(date: string, workingDays: Set<number>, holidayDates: Set<string>): boolean {
  if (holidayDates.has(date)) return false;
  const isoDow = ((new Date(`${date}T00:00:00.000Z`).getUTCDay() + 6) % 7) + 1; // JS 0=Sun..6=Sat -> ISO 1=Mon..7=Sun
  return workingDays.has(isoDow);
}

export type { InsightSubjectType, InsertInsightInput };
export type { ProjectId, MembershipId };
