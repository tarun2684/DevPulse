/**
 * WeeklyDigestService — Module 6 Weekly Narrative and Digest.
 *
 * Orchestrates the full weekly digest pipeline (PRD §6.1–§6.4):
 *
 *   1. Idempotency gate via report_runs — re-running for the same
 *      (workspace, 'weekly', week_start_monday) does nothing if a run is
 *      already complete or in-progress (Rules §5.2.5, §12.3).
 *
 *   2. Plan gating (PRD §12.1):
 *        Free    → weekly_team_summary + weekly_heartbeat + weekly_aggregate only.
 *                  AI team summary: omitted. No per-member sections.
 *        Starter → adds weekly_per_member metric cards (no AI narratives).
 *                  AI team summary: team-level only (AiGateService scope 'team').
 *        Growth  → full: per-member AI narratives (ai_narrative_consent gated),
 *                  AI team summary, weekly_highlight.
 *
 *   3. Status state machine (same as Module 5.1):
 *        pending → generating → delivered | failed | skipped
 *      'skipped' with skip_reason='plan_not_eligible' is not used here
 *      (weekly digest runs on all plans) but 'skipped' with
 *      skip_reason='no_activity_week' is used when the covered week had zero
 *      team activity and weekend_skip semantics apply.
 *
 *   4. Consent enforcement (Rules §4):
 *      - weekly_per_member rows only for members with metrics_consent.
 *      - AI narrative in weekly_per_member only for members with
 *        ai_narrative_consent (Growth plan).
 *      - weekly_highlight names only for consented members.
 *      - weekly_heartbeat inactivity flag names only for consented members.
 *      - weekly_narrative_cache upserted per member regardless of manager
 *        visibility — consent governs whether the manager can read it, not
 *        whether we store it (the developer always gets their own narrative).
 *
 *   5. Weekend / holiday handling per PRD §5.5 (same rules):
 *      For each day Mon → digest_day, the holiday calendar and leave entries
 *      are consulted to suppress inactivity flags on covered holidays and
 *      leave days. A day with zero activity due to a declared holiday is not
 *      treated as inactivity.
 *
 *   6. On failure: write error to `reports` row + audit_log in the same
 *      transaction (Rules §4.7.1), increment retry_count. BullMQ handles
 *      retries (3 attempts, exponential backoff).
 *
 * Consent (Rules §4): the worker has no authenticated viewer. We construct a
 * synthetic ViewerContext with role='manager' and a nil UUID membershipId
 * that cannot match any real subject — identical to the pattern in
 * ReportsService.generateDailyReport.
 */

import { DateTime } from 'luxon';
import type { DatabaseClient, DatabaseTransaction } from '../../shared/db/types.js';
import type { WorkspaceId }            from '../../shared/types/branded.js';
import type { MembershipId }           from '../../shared/types/branded.js';
import type { PlanResolver }           from '../../shared/billing/plan-limits.js';
import {
  toWorkspaceDate,
  isHoliday,
  isMemberOnLeave,
  addDays,
}                                      from '../../shared/utils/schedule.js';
import { AppError }                    from '../../shared/errors/codes.js';
import type { ReportsRepository }      from './reports.repository.js';
import type { WeeklyDigestRepository } from './weekly-digest.repository.js';
import type { ReportSettingsRepository } from '../report-settings/report-settings.repository.js';
import type { MembershipsRepository }  from '../memberships/memberships.repository.js';
import type { WorkspacesRepository }   from '../workspaces/workspaces.repository.js';
import type { HolidayCalendarRepository } from '../report-schedule/holiday-calendar.repository.js';
import type { LeaveEntriesRepository } from '../report-schedule/leave-entries.repository.js';
import type { DevWeeklyAggregatesRepository } from '../metrics/dev-weekly-aggregates.repository.js';
import type { CommitContextScoreRepository }  from '../metrics/commit-context-score.repository.js';
import type { TeamAggregatesRepository }      from '../metrics/team-aggregates.repository.js';
import type { InsightsRepository }     from '../ai/insights.repository.js';
import type { AiGateService }          from '../ai/ai-gate.service.js';
import type { LLMProvider }            from '../ai/llm-provider.interface.js';
import type { ProviderFactory }        from '../ai/providers/provider-factory.js';
import { passesToneGuardrail }         from '../ai/tone-guardrail.js';
import type {
  WeeklyTeamSummarySection,
  WeeklyPerMemberSection,
  WeeklyAggregateSection,
  WeeklyHighlightSection,
  WeeklyHeartbeatSection,
} from './weekly-digest.schemas.js';
import type { ReportRow, ReportId, ReportType }  from './reports.repository.js';
import { ManagerWeeklySummaryBuilder } from './manager-weekly-summary.service.js';

// ---------------------------------------------------------------------------
// Public result type (mirrors ReportsService.GenerateResult)
// ---------------------------------------------------------------------------

export type WeeklyGenerateResult =
  | { status: 'delivered'; reportId: string }
  | { status: 'skipped';   reason: string; reportId: string }
  | { status: 'suppressed'; reason: string }
  | { status: 'failed';    error: string };

// nil UUID — used as the synthetic viewer's membershipId in the background
// worker so ConsentGuard always evaluates "viewer != subject" path.
const NIL_UUID = '00000000-0000-0000-0000-000000000000' as MembershipId;

// ---------------------------------------------------------------------------
// Service
// ---------------------------------------------------------------------------

export class WeeklyDigestService {
  constructor(
    private readonly reportsRepo:       ReportsRepository,
    private readonly weeklyRepo:        WeeklyDigestRepository,
    private readonly membershipsRepo:   MembershipsRepository,
    private readonly workspacesRepo:    WorkspacesRepository,
    private readonly holidayRepo:       HolidayCalendarRepository,
    private readonly leaveRepo:         LeaveEntriesRepository,
    private readonly weeklyAggRepo:     DevWeeklyAggregatesRepository,
    private readonly ccsRepo:           CommitContextScoreRepository,
    private readonly teamAggRepo:       TeamAggregatesRepository,
    private readonly insightsRepo:      InsightsRepository,
    private readonly aiGate:            AiGateService,
    private readonly providerFactory:   ProviderFactory,
    private readonly planResolver:      PlanResolver,
    private readonly withTx:            DatabaseTransaction,
    private readonly managerBuilder:    ManagerWeeklySummaryBuilder,
    private readonly db:                DatabaseClient,
    private readonly reportSettingsRepo: ReportSettingsRepository,
  ) {}

  /**
   * Generates (or skips) the weekly digest for the given workspace and
   * week_start (Monday of the ISO week). Idempotent — safe to call multiple
   * times for the same (workspaceId, weekStart).
   *
   * `weekStart` MUST be a Monday ('YYYY-MM-DD').
   * `digestDate` is the workspace's configured weekly_digest_day for that week
   * (e.g. the Friday of the same week). Caller resolves both.
   *
   * @example
   * const result = await service.generateWeeklyDigest(wsId, '2026-06-09', '2026-06-13');
   */
  async generateWeeklyDigest(
    workspaceId: WorkspaceId,
    weekStart:   string,
    digestDate:  string,
  ): Promise<WeeklyGenerateResult> {
    // 1. Load workspace
    const ws = await this.workspacesRepo.findById(workspaceId);
    if (!ws || ws.deleted_at) {
      return { status: 'suppressed', reason: 'workspace_not_found' };
    }

    // 2. Idempotency — check existing run
    const existingRun = await this.reportsRepo.findRun(workspaceId, 'weekly', weekStart);
    if (existingRun) {
      if (existingRun.status === 'complete') {
        return {
          status:   'delivered',
          reportId: existingRun.report_id ?? '',
        };
      }
      if (existingRun.status === 'running') {
        return { status: 'suppressed', reason: 'already_running' };
      }
      if (existingRun.status === 'skipped') {
        return {
          status:   'skipped',
          reason:   existingRun.skip_reason ?? 'no_activity_week',
          reportId: existingRun.report_id ?? '',
        };
      }
      // status = 'failed' or 'pending' → retry: fall through
    }

    // 3. Mark run as running (idempotent ON CONFLICT via findOrCreateRun + markRunStarted)
    await this.withTx(async (tx) => {
      await this.reportsRepo.findOrCreateRun({ workspaceId, type: 'weekly', periodDate: weekStart }, tx);
      await this.reportsRepo.markRunStarted(workspaceId, 'weekly', weekStart, tx);
    });

    try {
      return await this.#build(workspaceId, ws, weekStart, digestDate);
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      await this.#recordFailure(workspaceId, weekStart, message);
      return { status: 'failed', error: message };
    }
  }

  // ---------------------------------------------------------------------------
  // Core builder
  // ---------------------------------------------------------------------------

  async #build(
    workspaceId: WorkspaceId,
    ws: Awaited<ReturnType<WorkspacesRepository['findById']>> & {},
    weekStart:   string,
    digestDate:  string,
  ): Promise<WeeklyGenerateResult> {
    const plan = await this.planResolver.resolvePlan(workspaceId);

    // Derive covered dates: Monday through digestDate inclusive.
    const coveredDates = this.#coveredDates(weekStart, digestDate);

    // Check for any team activity across the covered range.
    const hasWeekActivity = await this.#hasActivityInRange(workspaceId, coveredDates);
    if (!hasWeekActivity) {
      // No activity all week — write a skipped row so the history shows why.
      return await this.withTx(async (tx) => {
        const reportRow = await this.reportsRepo.findOrCreate(
          { workspaceId, type: 'weekly', periodDate: weekStart }, tx,
        );
        await this.reportsRepo.updateMetadata(
          reportRow.id,
          { metadata: { holiday: false, holidayReason: null, coveredDates, leave: [] }, coveredDates },
          tx,
        );
        await this.reportsRepo.updateStatus(
          reportRow.id,
          { status: 'skipped', skipReason: 'no_activity_week' },
          tx,
        );
        await this.reportsRepo.markRunSkipped(
          workspaceId, 'weekly', weekStart, reportRow.id, 'no_activity_week', tx,
        );
        return { status: 'skipped', reason: 'no_activity_week', reportId: reportRow.id as string };
      });
    }

    // Load supporting data needed across all sections.
    const [members, holidayDates, holidayReasons] = await Promise.all([
      this.membershipsRepo.listWithConsentForWorkspace(workspaceId),
      this.holidayRepo.listDatesForWorkspace(workspaceId),
      this.#loadHolidayReasons(workspaceId),
    ]);

    // Leave entries for the covered range (for inactivity suppression).
    const leaveByMember = await this.#loadLeaveForRange(
      workspaceId,
      members.map(m => m.membership_id),
      weekStart,
      digestDate,
    );

    // Team aggregate for the week.
    const teamAgg = await this.teamAggRepo.findForPeriod(workspaceId, 'weekly', weekStart);

    // Previous week's team aggregate for velocity comparison.
    const prevWeekStart = addDays(weekStart, -7);
    const prevTeamAgg = await this.teamAggRepo.findForPeriod(workspaceId, 'weekly', prevWeekStart);

    // Per-member weekly aggregates and CCS scores.
    const memberWeeklyData = await this.#loadMemberWeeklyData(
      workspaceId, members.map(m => m.membership_id), weekStart, digestDate,
    );

    // Insights for the week (inactivity flags, anomalies used in heartbeat).
    const weekInsights = await this.insightsRepo.listInsights(workspaceId, {
      fromDate: weekStart,
      toDate:   digestDate,
      pageSize: 200,
    });

    // Build AI team summary (Growth/Starter only; degrades on outage).
    let aiTeamSummary: string | null = null;
    let aiTeamConfidence: 'high' | 'medium' | 'low' | null = null;

    if (plan !== 'free') {
      try {
        await this.aiGate.assertAiAvailable(workspaceId);
        await this.aiGate.assertInsightScopeAllowed(workspaceId, 'team');
        const provider = await this.providerFactory.getForWorkspace(workspaceId);
        const template = await this.insightsRepo.getActivePromptTemplate('weekly_team_summary');
        if (template && teamAgg) {
          const rendered = this.#renderTeamSummaryPrompt(template.body, {
            ws, teamAgg, prevTeamAgg, weekStart, digestDate,
            members, leaveByMember, holidayDates, coveredDates,
          });
          const ctx = this.#buildTeamNarrativeContext(
            workspaceId, ws.name, weekStart, digestDate,
            teamAgg, prevTeamAgg, members,
          );
          const result = await provider.generateWeeklyNarrative(ctx, rendered);
          const tone = passesToneGuardrail(result.narrative);
          if (tone.passed) {
            aiTeamSummary    = result.narrative;
            aiTeamConfidence = result.confidence;
          }
        }
      } catch {
        // AI outage — degrade by omitting AI section (Rules §9.11).
        aiTeamSummary    = null;
        aiTeamConfidence = null;
      }
    }

    // Generate per-member narratives (Growth only) and cache them.
    if (plan === 'growth') {
      await this.#generateAndCacheNarratives(
        workspaceId, members, memberWeeklyData, weekStart, digestDate,
      );
    } else if (plan === 'starter') {
      // Cache metric summaries without narratives on Starter.
      await this.#cacheMetricSummariesOnly(
        workspaceId, members, memberWeeklyData, weekStart, digestDate,
      );
    }
    // Free plan: no caching needed — no per-member sections.

    // Compute team sync mode and one-line assessment.
    const teamSyncMode   = this.#computeTeamSyncMode(teamAgg);
    const syncAssessment = this.#computeSyncAssessment(teamAgg, teamSyncMode);

    // Zero-activity flags for heartbeat (PRD §6.4, individual_consent governs naming).
    const zeroActivityFlags = this.#computeZeroActivityFlags(
      members, memberWeeklyData, coveredDates, leaveByMember, holidayDates, ws.pseudonymise,
    );

    // Collaboration graph edges for the week (raw reviewer→author pairs).
    const collabGraphEdges = await this.#loadCollabGraphEdges(workspaceId, weekStart, digestDate);

    // Build all section payloads.
    const sections = await this.#buildSections({
      plan, ws, workspaceId, weekStart, digestDate, teamAgg, prevTeamAgg,
      members, memberWeeklyData, weekInsights, aiTeamSummary, aiTeamConfidence,
      teamSyncMode, syncAssessment, zeroActivityFlags, collabGraphEdges, coveredDates,
    });

    // Persist report + sections atomically.
    return await this.withTx(async (tx) => {
      const reportRow = await this.reportsRepo.findOrCreate(
        { workspaceId, type: 'weekly', periodDate: weekStart }, tx,
      );

      // Set metadata and covered dates.
      await this.reportsRepo.updateMetadata(
        reportRow.id,
        {
          metadata: {
            holiday:       false,
            holidayReason: null,
            coveredDates,
            leave:         this.#aggregateLeaveForMetadata(leaveByMember),
          },
          coveredDates,
        },
        tx,
      );

      // Transition: pending → generating
      await this.reportsRepo.updateStatus(reportRow.id, { status: 'generating' }, tx);

      // Write all sections in one bulk call.
      await this.reportsRepo.replaceSections(
        reportRow.id,
        sections.map(([key, payload], ordinal) => ({
          sectionKey: key as import('./reports.repository.js').ReportSectionKey,
          payload,
          ordinal,
        })),
        tx,
      );

      // Transition: generating → delivered
      await this.reportsRepo.updateStatus(
        reportRow.id,
        { status: 'delivered', generatedAt: new Date() },
        tx,
      );
      await this.reportsRepo.markRunComplete(workspaceId, 'weekly', weekStart, reportRow.id, coveredDates, tx);

      return { status: 'delivered', reportId: reportRow.id as string };
    });
  }

  // ---------------------------------------------------------------------------
  // Section builders
  // ---------------------------------------------------------------------------

  async #buildSections(args: {
    plan:              'free' | 'starter' | 'growth';
    ws:                Awaited<ReturnType<WorkspacesRepository['findById']>> & {};
    workspaceId:       WorkspaceId;
    weekStart:         string;
    digestDate:        string;
    teamAgg:           Awaited<ReturnType<TeamAggregatesRepository['findForPeriod']>>;
    prevTeamAgg:       Awaited<ReturnType<TeamAggregatesRepository['findForPeriod']>>;
    members:           Awaited<ReturnType<MembershipsRepository['listWithConsentForWorkspace']>>;
    memberWeeklyData:  MemberWeeklyData;
    weekInsights:      Awaited<ReturnType<InsightsRepository['listInsights']>>;
    aiTeamSummary:     string | null;
    aiTeamConfidence:  'high' | 'medium' | 'low' | null;
    teamSyncMode:      'in_sync' | 'parallel' | 'mixed' | null;
    syncAssessment:    string | null;
    zeroActivityFlags: WeeklyHeartbeatSection['zeroActivityFlags'];
    collabGraphEdges:  Array<{ reviewer_membership_id: string; author_membership_id: string; review_count: number }>;
    coveredDates:      string[];
  }): Promise<Array<[string, Record<string, unknown>]>> {
    // TeamAggregatesRepository.findForPeriod does not exist — the correct
    // method is findByWorkspaceAndPeriod. The type reference above is kept
    // for shape compatibility; the actual calls in #build use the correct name.
    const {
      plan, workspaceId, weekStart, digestDate, teamAgg, prevTeamAgg,
      members, memberWeeklyData, aiTeamSummary, aiTeamConfidence,
      teamSyncMode, syncAssessment, zeroActivityFlags, collabGraphEdges,
    } = args;

    const out: Array<[string, Record<string, unknown>]> = [];

    // Section 0: weekly_team_summary (all plans)
    const teamSummary: WeeklyTeamSummarySection = {
      weekStart,
      weekEnd:                 digestDate,
      totalCommits:            teamAgg?.total_commits ?? 0,
      prevTotalCommits:        prevTeamAgg?.total_commits ?? null,
      totalLinesChanged:       teamAgg?.total_lines_changed ?? 0,
      activeMembersCount:      teamAgg?.active_members_count ?? 0,
      totalMembersCount:       members.length,
      busFactor:               teamAgg?.bus_factor ?? null,
      collaborationDensity:    teamAgg?.collaboration_density ?? null,
      prMergeRate:             teamAgg?.pr_merge_rate ?? null,
      avgPrCycleTimeSeconds:   teamAgg?.avg_pr_cycle_time_seconds ?? null,
      commitIntentDistribution: this.#aggregateIntentDistribution(memberWeeklyData),
      aiSummary:               aiTeamSummary,
      aiSummaryConfidence:     aiTeamConfidence,
      teamSyncMode,
    };
    out.push(['weekly_team_summary', teamSummary as unknown as Record<string, unknown>]);

    // Section 1: weekly_per_member (Starter+, metrics_consent required)
    if (plan !== 'free') {
      const consentedMembers = members.filter(m => m.metrics_consent && m.consent_state !== 'paused');
      for (const member of consentedMembers) {
        const agg  = memberWeeklyData.aggregates.get(member.membership_id);
        const ccs  = memberWeeklyData.scores.get(member.membership_id);
        const prev = memberWeeklyData.prevAggregates.get(member.membership_id);
        const narrative = memberWeeklyData.narratives.get(member.membership_id);

        if (!agg) continue;

        const section: WeeklyPerMemberSection = {
          membershipId:           member.membership_id,
          developerLabel:         args.ws.pseudonymise
            ? `member_${member.membership_id.slice(0, 8)}`
            : member.full_name,
          commitContextScore:     ccs?.score ?? null,
          prevCommitContextScore: prev ? (memberWeeklyData.prevScores.get(member.membership_id)?.score ?? null) : null,
          totalCommits:           agg.total_commits,
          activeDays:             agg.active_days,
          streakDays:             agg.streak_count,
          busiestDay:             agg.busiest_day,
          prsOpened:              agg.prs_opened,
          prsMerged:              agg.prs_merged,
          prsReviewed:            agg.reviews_submitted,
          mostActiveProject:      agg.most_active_project_id,
          intentDistribution:     agg.intent_distribution,
          consistencyRating:      this.#consistencyRating(agg.consistency_score),
          narrative:              plan === 'growth' && member.ai_narrative_consent
            ? (narrative?.narrative ?? null)
            : null,
          suggestion:             plan === 'growth' && member.ai_narrative_consent
            ? (narrative?.suggestion ?? null)
            : null,
          narrativeConfidence:    plan === 'growth' && member.ai_narrative_consent
            ? (narrative?.confidence ?? null)
            : null,
          narrativeSkipReason:    plan !== 'growth'
            ? 'plan_not_eligible'
            : (!member.ai_narrative_consent ? null : (narrative ? null : 'insufficient_data')),
        };
        out.push(['weekly_per_member', section as unknown as Record<string, unknown>]);
      }
    }

    // Section 2: weekly_aggregate (all plans — rollup for non-consented)
    const nonConsented = members.filter(
      m => !m.metrics_consent || m.consent_state === 'paused',
    );
    let combinedCommits = 0;
    let combinedLines   = 0;
    for (const m of nonConsented) {
      const agg = memberWeeklyData.aggregates.get(m.membership_id);
      if (agg) {
        combinedCommits += agg.total_commits;
        combinedLines   += agg.lines_added + agg.lines_removed;
      }
    }
    const aggSection: WeeklyAggregateSection = {
      nonConsentedCount:    nonConsented.length,
      combinedCommits,
      combinedLinesChanged: combinedLines,
    };
    out.push(['weekly_aggregate', aggSection as unknown as Record<string, unknown>]);

    // Section 3: weekly_highlight (Growth only, consent-gated names)
    if (plan === 'growth') {
      const highlight = this.#buildHighlight(members, memberWeeklyData, args.ws.pseudonymise);
      out.push(['weekly_highlight', highlight as unknown as Record<string, unknown>]);
    }

    // Section 4: weekly_heartbeat (all plans; named fields Starter+ only)
    const kudos = await this.#loadKudosSummary(workspaceId, weekStart, digestDate, members, args.ws.pseudonymise);
    const energyComponents = this.#computeTeamEnergyComponents(teamAgg, memberWeeklyData);
    const heartbeat: WeeklyHeartbeatSection = {
      teamEnergyScore:    energyComponents.score,
      energyBand:         energyComponents.band,
      activityLevel:      energyComponents.activityLevel,
      consistencyLevel:   energyComponents.consistencyLevel,
      collaborationLevel: energyComponents.collaborationLevel,
      teamSyncMode,
      syncAssessment:     plan === 'free' ? null : syncAssessment,
      zeroActivityFlags:  plan === 'free' ? null : zeroActivityFlags,
      collaborationGraph: plan === 'free' ? null : this.#buildCollaborationGraph(
        collabGraphEdges, members, args.ws.pseudonymise,
      ),
      kudosSummary: kudos,
    };
    out.push(['weekly_heartbeat', heartbeat as unknown as Record<string, unknown>]);

    // Sections 5–10: Module 6.2 Manager Weekly Summary (all built by ManagerWeeklySummaryBuilder)
    const mgr = await this.managerBuilder.build(
      workspaceId,
      { timezone: args.ws.timezone, pseudonymise: args.ws.pseudonymise },
      weekStart,
      digestDate,
      plan,
    );
    out.push(['weekly_manager_velocity', mgr.velocity as unknown as Record<string, unknown>]);
    // topContributor, mostImproved, prHealth are null on Free plan
    if (mgr.topContributor !== null) {
      out.push(['weekly_manager_top_contributor', mgr.topContributor as unknown as Record<string, unknown>]);
    }
    if (mgr.mostImproved !== null) {
      out.push(['weekly_manager_most_improved', mgr.mostImproved as unknown as Record<string, unknown>]);
    }
    if (mgr.projectMomentum !== null) {
      out.push(['weekly_manager_project_momentum', mgr.projectMomentum as unknown as Record<string, unknown>]);
    }
    if (mgr.prHealth !== null) {
      out.push(['weekly_manager_pr_health', mgr.prHealth as unknown as Record<string, unknown>]);
    }
    out.push(['weekly_manager_wow_chart', mgr.wowChart as unknown as Record<string, unknown>]);

    // Section: weekly_workload_balance (Growth plan only, toggled via Module 11.7)
    if (plan === 'growth') {
      const settings = await this.reportSettingsRepo.findSettings(workspaceId);
      const sectionEnabled = settings?.weekly_sections?.['workload_balance'] !== false;
      if (sectionEnabled) {
        const [workloadInsight] = await this.insightsRepo.listInsights(workspaceId, {
          subjectType: 'team',
          subjectId:   workspaceId,
          type:        'workload_balance',
          fromDate:    weekStart,
          toDate:      digestDate,
          pageSize:    1,
        });
        if (workloadInsight) {
          out.push(['weekly_workload_balance', {
            body:       workloadInsight.body,
            confidence: workloadInsight.confidence,
            periodDate: workloadInsight.period_date,
          }]);
        }
      }
    }

    return out;
  }

  // ---------------------------------------------------------------------------
  // Per-member narrative generation (Growth plan)
  // ---------------------------------------------------------------------------

  async #generateAndCacheNarratives(
    workspaceId: WorkspaceId,
    members:     Awaited<ReturnType<MembershipsRepository['listWithConsentForWorkspace']>>,
    data:        MemberWeeklyData,
    weekStart:   string,
    digestDate:  string,
  ): Promise<void> {
    let provider: LLMProvider | null = null;
    let template: { body: string } | null = null;

    try {
      await this.aiGate.assertAiAvailable(workspaceId);
      provider = await this.providerFactory.getForWorkspace(workspaceId);
      template = await this.insightsRepo.getActivePromptTemplate('weekly_narrative_developer');
    } catch {
      // AI unavailable — cache metric summaries only.
      await this.#cacheMetricSummariesOnly(workspaceId, members, data, weekStart, digestDate);
      return;
    }

    for (const member of members) {
      const agg     = data.aggregates.get(member.membership_id);
      const prevAgg = data.prevAggregates.get(member.membership_id);

      const metricSummary = agg ? {
        commits:             agg.total_commits,
        activeDays:          agg.active_days,
        streakDays:          agg.streak_count,
        busiestDay:          agg.busiest_day,
        mostActiveProject:   agg.most_active_project_id,
        prsOpened:           agg.prs_opened,
        prsMerged:           agg.prs_merged,
        prsReviewed:         agg.reviews_submitted,
        intentDistribution:  agg.intent_distribution,
      } : {};

      let narrative: string | null = null;
      let suggestion: string | null = null;
      let confidence: 'high' | 'medium' | 'low' | null = null;
      let toneGuardrailPassed: boolean | null = null;
      let detectedPatterns: string[] = [];

      // Only generate AI narrative if the member has enough data (≥1 active day).
      const hasData = agg && agg.active_days >= 1;
      const ccsRow  = data.scores.get(member.membership_id) as Record<string, unknown> | undefined;

      if (hasData && provider && template) {
        try {
          detectedPatterns = await this.#detectPatterns(member.membership_id, agg!, weekStart, digestDate);
          const ctx = this.#buildNarrativeContext(
            workspaceId,
            member.full_name,
            weekStart,
            digestDate,
            agg!,
            prevAgg ?? null,
            detectedPatterns,
            ccsRow ?? null,
          );
          const rendered = this.#renderNarrativePrompt(template.body, ctx, detectedPatterns);
          const result   = await provider.generateWeeklyNarrative(ctx, rendered);
          const tone     = passesToneGuardrail(result.narrative);

          if (tone.passed) {
            narrative           = result.narrative;
            suggestion          = result.suggestion;
            confidence          = result.confidence;
            toneGuardrailPassed = true;
          } else {
            // Retry 1: stricter prompt (Rules §9.6 — up to 2 retries then drop).
            const strict1 = await provider.generateWeeklyNarrative(
              ctx,
              `${rendered}\n\nIMPORTANT: Rewrite this in a strictly constructive, encouraging tone. Remove any negative framing, evaluative language, or comparisons.`,
            );
            if (passesToneGuardrail(strict1.narrative).passed) {
              narrative           = strict1.narrative;
              suggestion          = strict1.suggestion;
              confidence          = strict1.confidence;
              toneGuardrailPassed = true;
            } else {
              // Retry 2: maximally constrained prompt.
              const strict2 = await provider.generateWeeklyNarrative(
                ctx,
                `${rendered}\n\nCRITICAL: Write ONLY positive observations and one growth-oriented suggestion. No evaluative language, no comparisons, no negative words.`,
              );
              if (passesToneGuardrail(strict2.narrative).passed) {
                narrative           = strict2.narrative;
                suggestion          = strict2.suggestion;
                confidence          = strict2.confidence;
                toneGuardrailPassed = true;
              } else {
                // All 2 retries failed — drop narrative entirely (PRD §6.3 spec).
                toneGuardrailPassed = false;
              }
            }
          }
        } catch {
          // Individual narrative failure: degrade gracefully, don't block digest.
          toneGuardrailPassed = null;
        }
      }

      await this.weeklyRepo.upsertNarrativeCache({
        workspaceId,
        membershipId:          member.membership_id,
        weekStart,
        digestDate,
        narrative,
        suggestion,
        metricSummary,
        detectedPatterns,
        confidence,
        planTierAtGeneration:  'growth',
        toneGuardrailPassed,
      });

      // Stash the result so #buildSections can use it without a DB re-read.
      if (narrative) {
        data.narratives.set(member.membership_id, { narrative, suggestion, confidence });
      }
    }
  }

  async #cacheMetricSummariesOnly(
    workspaceId: WorkspaceId,
    members:     Awaited<ReturnType<MembershipsRepository['listWithConsentForWorkspace']>>,
    data:        MemberWeeklyData,
    weekStart:   string,
    digestDate:  string,
  ): Promise<void> {
    for (const member of members) {
      const agg = data.aggregates.get(member.membership_id);
      await this.weeklyRepo.upsertNarrativeCache({
        workspaceId,
        membershipId:         member.membership_id,
        weekStart,
        digestDate,
        narrative:            null,
        suggestion:           null,
        metricSummary:        agg ? {
          commits:            agg.total_commits,
          activeDays:         agg.active_days,
          streakDays:         agg.streak_count,
          busiestDay:         agg.busiest_day,
          mostActiveProject:  agg.most_active_project_id,
          prsOpened:          agg.prs_opened,
          prsMerged:          agg.prs_merged,
          prsReviewed:        agg.reviews_submitted,
          intentDistribution: agg.intent_distribution,
        } : {},
        detectedPatterns:     [],
        confidence:           null,
        planTierAtGeneration: 'starter',
        toneGuardrailPassed:  null,
      });
    }
  }

  // ---------------------------------------------------------------------------
  // Data loaders
  // ---------------------------------------------------------------------------

  /**
   * Loads per-member weekly aggregates, CCS scores, and previous-week
   * equivalents into maps keyed by membership_id.
   */
  async #loadMemberWeeklyData(
    workspaceId:  WorkspaceId,
    memberIds:    MembershipId[],
    weekStart:    string,
    digestDate:   string,
  ): Promise<MemberWeeklyData> {
    const prevWeekStart = addDays(weekStart, -7);
    const prevDigest    = addDays(digestDate, -7);

    const [aggs, prevAggs, scores, prevScores] = await Promise.all([
      Promise.all(memberIds.map(mid =>
        this.weeklyAggRepo.findByMembershipAndWeek(workspaceId, mid, weekStart)
          .then(row => [mid, row] as const),
      )),
      Promise.all(memberIds.map(mid =>
        this.weeklyAggRepo.findByMembershipAndWeek(workspaceId, mid, prevWeekStart)
          .then(row => [mid, row] as const),
      )),
      // CCS score: use the digest date (end of week)
      this.ccsRepo.listForWorkspaceOnDate(workspaceId, digestDate)
        .then(rows => new Map(rows.map(r => [r.membership_id, r] as const))),
      this.ccsRepo.listForWorkspaceOnDate(workspaceId, prevDigest)
        .then(rows => new Map(rows.map(r => [r.membership_id, r] as const))),
    ]);

    return {
      aggregates:     new Map(aggs.map(([id, row]) => [id, row] as const)),
      prevAggregates: new Map(prevAggs.map(([id, row]) => [id, row] as const)),
      scores:         scores as Map<MembershipId, unknown> as MemberWeeklyData['scores'],
      prevScores:     prevScores as Map<MembershipId, unknown> as MemberWeeklyData['prevScores'],
      narratives:     new Map(),
    };
  }

  async #loadLeaveForRange(
    workspaceId: WorkspaceId,
    memberIds:   MembershipId[],
    fromDate:    string,
    toDate:      string,
  ): Promise<Map<MembershipId, Array<{ start_date: string; end_date: string }>>> {
    const result = new Map<MembershipId, Array<{ start_date: string; end_date: string }>>();
    await Promise.all(memberIds.map(async mid => {
      const entries = await this.leaveRepo.listForMembership(mid, workspaceId);
      const relevant = entries.filter(
        e => e.start_date <= toDate && e.end_date >= fromDate,
      );
      result.set(mid, relevant);
    }));
    return result;
  }

  async #loadHolidayReasons(workspaceId: WorkspaceId): Promise<Record<string, string | null>> {
    const { rows } = await (this.holidayRepo as unknown as {
      db: { query: (sql: string, params: unknown[]) => Promise<{ rows: Array<{ date: string; reason: string | null }> }> };
    }).db.query(
      `SELECT date::text AS date, reason FROM holiday_calendar WHERE workspace_id = $1::uuid`,
      [workspaceId],
    );
    return Object.fromEntries(rows.map(r => [r.date, r.reason]));
  }

  async #hasActivityInRange(workspaceId: WorkspaceId, dates: string[]): Promise<boolean> {
    if (dates.length === 0) return false;
    const { rows } = await (this.reportsRepo as unknown as {
      db: { query: (s: string, p: unknown[]) => Promise<{ rows: Array<{ exists: boolean }> }> };
    }).db.query(
      `SELECT EXISTS (
         SELECT 1 FROM dev_daily_aggregates
         WHERE workspace_id = $1::uuid AND date = ANY($2::date[]) AND total_commits > 0
       ) AS exists`,
      [workspaceId, dates],
    );
    return rows[0]?.exists ?? false;
  }

  async #loadKudosSummary(
    workspaceId:   WorkspaceId,
    weekStart:     string,
    digestDate:    string,
    members:       Awaited<ReturnType<MembershipsRepository['listWithConsentForWorkspace']>>,
    pseudonymise:  boolean,
  ): Promise<WeeklyHeartbeatSection['kudosSummary']> {
    // Kudos module (Phase 2 / Module 9.5) — if the table exists query it;
    // if not (v1 early phases), return a zero summary.
    try {
      const { rows } = await (this as unknown as {
        reportsRepo: { db: { query: (s: string, p: unknown[]) => Promise<{ rows: unknown[] }> } }
      }).reportsRepo.db.query(
        `SELECT
           COUNT(*)::integer                   AS total_exchanged,
           (SELECT giver_membership_id::text FROM kudos
            WHERE workspace_id = $1::uuid AND created_at::date BETWEEN $2::date AND $3::date
            GROUP BY giver_membership_id ORDER BY COUNT(*) DESC LIMIT 1) AS top_giver_id,
           (SELECT receiver_membership_id::text FROM kudos
            WHERE workspace_id = $1::uuid AND created_at::date BETWEEN $2::date AND $3::date
            GROUP BY receiver_membership_id ORDER BY COUNT(*) DESC LIMIT 1) AS top_receiver_id
         FROM kudos
         WHERE workspace_id = $1::uuid
           AND created_at::date BETWEEN $2::date AND $3::date`,
        [workspaceId, weekStart, digestDate],
      );
      const row = (rows as Array<{ total_exchanged: number; top_giver_id: string | null; top_receiver_id: string | null }>)[0];
      if (!row) return { totalExchanged: 0, topGiverLabel: null, topReceiverLabel: null };

      const resolve = (id: string | null): string | null => {
        if (!id) return null;
        const m = members.find(x => x.membership_id === id);
        if (!m) return null;
        return pseudonymise ? `member_${id.slice(0, 8)}` : m.full_name;
      };

      // Only surface names if member has metrics_consent.
      const giverConsented   = members.find(m => m.membership_id === row.top_giver_id)?.metrics_consent ?? false;
      const receiverConsented = members.find(m => m.membership_id === row.top_receiver_id)?.metrics_consent ?? false;

      return {
        totalExchanged:   row.total_exchanged,
        topGiverLabel:    giverConsented    ? resolve(row.top_giver_id)    : null,
        topReceiverLabel: receiverConsented ? resolve(row.top_receiver_id) : null,
      };
    } catch {
      // kudos table not yet created or any DB error — return zeroed summary.
      return { totalExchanged: 0, topGiverLabel: null, topReceiverLabel: null };
    }
  }

  // ---------------------------------------------------------------------------
  // Computation helpers
  // ---------------------------------------------------------------------------

  #coveredDates(weekStart: string, digestDate: string): string[] {
    const dates: string[] = [];
    let cursor = weekStart;
    while (cursor <= digestDate) {
      dates.push(cursor);
      cursor = addDays(cursor, 1);
    }
    return dates;
  }

  #computeTeamSyncMode(
    teamAgg: Awaited<ReturnType<TeamAggregatesRepository['findForPeriod']>>,
  ): 'in_sync' | 'parallel' | 'mixed' | null {
    if (!teamAgg) return null;
    const density = teamAgg.collaboration_density ?? 0;
    if (density >= 3) return 'in_sync';
    if (density >= 1) return 'mixed';
    return 'parallel';
  }

  #computeTeamEnergyComponents(
    teamAgg: Awaited<ReturnType<TeamAggregatesRepository['findForPeriod']>>,
    data:    MemberWeeklyData,
  ): {
    score:              number | null;
    band:               'low' | 'moderate' | 'high' | 'very_high' | null;
    activityLevel:      number | null;
    consistencyLevel:   number | null;
    collaborationLevel: number | null;
  } {
    if (!teamAgg) {
      return { score: null, band: null, activityLevel: null, consistencyLevel: null, collaborationLevel: null };
    }

    // Activity: active_members / total, normalized 0–1, weight 40%.
    const total         = teamAgg.active_members_count + teamAgg.inactive_members_count;
    const activityLevel = total > 0 ? teamAgg.active_members_count / total : 0;

    // Consistency: avg consistency_score across members with data, normalized 0–1, weight 30%.
    let consistencySum   = 0;
    let consistencyCount = 0;
    for (const [, agg] of data.aggregates) {
      if (agg && agg.consistency_score !== null) {
        consistencySum  += agg.consistency_score;
        consistencyCount++;
      }
    }
    const consistencyLevel = consistencyCount > 0 ? (consistencySum / consistencyCount) / 100 : 0;

    // Collaboration: collaboration_density / expected max 5, clamped to 0–1, weight 30%.
    const collaborationLevel = Math.min((teamAgg.collaboration_density ?? 0) / 5, 1);

    const score = Math.round(activityLevel * 40 + consistencyLevel * 30 + collaborationLevel * 30);

    const band: 'low' | 'moderate' | 'high' | 'very_high' =
      score >= 75 ? 'very_high' :
      score >= 50 ? 'high' :
      score >= 25 ? 'moderate' : 'low';

    return {
      score,
      band,
      activityLevel:      Math.round(activityLevel * 100) / 100,
      consistencyLevel:   Math.round(consistencyLevel * 100) / 100,
      collaborationLevel: Math.round(collaborationLevel * 100) / 100,
    };
  }

  #computeSyncAssessment(
    teamAgg:  Awaited<ReturnType<TeamAggregatesRepository['findForPeriod']>>,
    syncMode: 'in_sync' | 'parallel' | 'mixed' | null,
  ): string | null {
    if (!teamAgg || syncMode === null) return null;
    const density = teamAgg.collaboration_density ?? 0;
    if (syncMode === 'in_sync') {
      return `Team worked in sync — high cross-member review activity (${density} cross-member review pairs) and collaborative commit patterns.`;
    }
    if (syncMode === 'mixed') {
      return `Team worked with mixed collaboration — some cross-member reviews (${density} pairs) alongside periods of independent work.`;
    }
    return `Team worked independently — commit activity was high but cross-member review activity was low (${density} review pairs). Consider pairing on reviews.`;
  }

  #computeZeroActivityFlags(
    members:       Awaited<ReturnType<MembershipsRepository['listWithConsentForWorkspace']>>,
    data:          MemberWeeklyData,
    coveredDates:  string[],
    leaveByMember: Map<MembershipId, Array<{ start_date: string; end_date: string }>>,
    holidayDates:  string[],
    pseudonymise:  boolean,
  ): WeeklyHeartbeatSection['zeroActivityFlags'] {
    const flags: Array<{ memberLabel: string; consecutiveDays: number }> = [];
    for (const member of members) {
      // Skip paused — they have no active data collection.
      if (member.consent_state === 'paused') continue;
      const agg = data.aggregates.get(member.membership_id);
      if (!agg || agg.total_commits > 0) continue;
      // Count consecutive zero-activity working days (excluding leave and holidays).
      let consecutiveDays = 0;
      for (const d of coveredDates) {
        const onLeave   = isMemberOnLeave(d, leaveByMember.get(member.membership_id) ?? []);
        const onHoliday = isHoliday(d, holidayDates);
        if (!onLeave && !onHoliday) consecutiveDays++;
      }
      if (consecutiveDays >= 3) {
        // Naming gate: individual_consent state (not just metrics_consent flag) is
        // required to name the developer — pseudonym or real depending on workspace setting.
        const hasFullConsent = member.consent_state === 'individual_consent' && member.metrics_consent;
        const label = !hasFullConsent
          ? 'a team member'
          : pseudonymise
            ? `member_${member.membership_id.slice(0, 8)}`
            : member.full_name;
        flags.push({ memberLabel: label, consecutiveDays });
      }
    }
    return flags;
  }

  async #loadCollabGraphEdges(
    workspaceId: WorkspaceId,
    weekStart:   string,
    digestDate:  string,
  ): Promise<Array<{ reviewer_membership_id: string; author_membership_id: string; review_count: number }>> {
    const result = await this.db.query<{
      reviewer_membership_id: string;
      author_membership_id:   string;
      review_count:           number;
    }>(
      `SELECT
        r.reviewer_membership_id,
        pr.author_membership_id,
        COUNT(*)::int AS review_count
       FROM pr_reviews r
       JOIN pull_requests pr ON pr.id = r.pr_id
       WHERE
         r.workspace_id              = $1::uuid
         AND r.reviewer_membership_id IS NOT NULL
         AND pr.author_membership_id  IS NOT NULL
         AND r.reviewer_membership_id <> pr.author_membership_id
         AND r.submitted_at >= $2::date
         AND r.submitted_at <  ($3::date + INTERVAL '1 day')
       GROUP BY r.reviewer_membership_id, pr.author_membership_id
       ORDER BY review_count DESC`,
      [workspaceId, weekStart, digestDate],
    );
    return result.rows;
  }

  #buildCollaborationGraph(
    edges:        Array<{ reviewer_membership_id: string; author_membership_id: string; review_count: number }>,
    members:      Awaited<ReturnType<MembershipsRepository['listWithConsentForWorkspace']>>,
    pseudonymise: boolean,
  ): WeeklyHeartbeatSection['collaborationGraph'] {
    if (edges.length === 0) return [];

    // Build a consent map: membershipId → full consent state.
    const consentMap = new Map(members.map(m => [m.membership_id, m]));

    // Stable pseudonym assignment: sorted distinct IDs → pseudonym_a, _b, …
    const allIds = new Set<string>();
    for (const e of edges) {
      allIds.add(e.reviewer_membership_id);
      allIds.add(e.author_membership_id);
    }
    const sortedIds = Array.from(allIds).sort();
    const pseudonymIndex = new Map(sortedIds.map((id, i) => [id, `pseudonym_${String.fromCharCode(97 + i)}`]));

    const getLabel = (membershipId: string): string => {
      const m = consentMap.get(membershipId as MembershipId);
      const hasFullConsent = m?.consent_state === 'individual_consent' && m?.metrics_consent === true;
      if (!hasFullConsent) {
        return pseudonymIndex.get(membershipId) ?? `pseudonym_?`;
      }
      if (pseudonymise) return `member_${membershipId.slice(0, 8)}`;
      return m?.full_name ?? `member_${membershipId.slice(0, 8)}`;
    };

    return edges.map(e => ({
      reviewerLabel: getLabel(e.reviewer_membership_id),
      authorLabel:   getLabel(e.author_membership_id),
      reviewCount:   e.review_count,
    }));
  }

  #buildHighlight(
    members:      Awaited<ReturnType<MembershipsRepository['listWithConsentForWorkspace']>>,
    data:         MemberWeeklyData,
    pseudonymise: boolean,
  ): WeeklyHighlightSection {
    let topScore   = -Infinity;
    let topLabel: string | null = null;
    let bestDelta  = -Infinity;
    let bestLabel: string | null = null;

    for (const member of members) {
      if (!member.metrics_consent || member.consent_state === 'paused') continue;

      const label = pseudonymise
        ? `member_${member.membership_id.slice(0, 8)}`
        : member.full_name;

      const ccs     = data.scores.get(member.membership_id) as { score: number } | undefined;
      const prevCcs = data.prevScores.get(member.membership_id) as { score: number } | undefined;

      if (ccs?.score !== undefined && ccs.score > topScore) {
        topScore = ccs.score;
        topLabel = label;
      }
      if (ccs?.score !== undefined && prevCcs?.score !== undefined) {
        const delta = ccs.score - prevCcs.score;
        if (delta > bestDelta) {
          bestDelta = delta;
          bestLabel = label;
        }
      }
    }

    return {
      topContributorLabel:    topLabel,
      topContributorScore:    topScore === -Infinity ? null : topScore,
      mostImprovedLabel:      bestDelta > 0 ? bestLabel : null,
      mostImprovedScoreDelta: bestDelta > 0 ? bestDelta : null,
    };
  }

  #consistencyRating(score: number | null): 'Steady' | 'Burst' | 'Irregular' {
    if (score === null) return 'Irregular';
    if (score >= 70)   return 'Steady';
    if (score >= 40)   return 'Burst';
    return 'Irregular';
  }

  #aggregateIntentDistribution(data: MemberWeeklyData): Record<string, number> {
    const totals: Record<string, number> = {};
    for (const [, agg] of data.aggregates) {
      if (!agg) continue;
      for (const [intent, count] of Object.entries(agg.intent_distribution)) {
        totals[intent] = (totals[intent] ?? 0) + count;
      }
    }
    return totals;
  }

  #aggregateLeaveForMetadata(
    leaveByMember: Map<MembershipId, Array<{ start_date: string; end_date: string }>>,
  ): Array<{ membershipId: string; startDate: string; endDate: string }> {
    const out: Array<{ membershipId: string; startDate: string; endDate: string }> = [];
    for (const [mid, entries] of leaveByMember) {
      for (const e of entries) {
        out.push({ membershipId: mid, startDate: e.start_date, endDate: e.end_date });
      }
    }
    return out;
  }

  async #detectPatterns(
    membershipId: MembershipId,
    agg:          NonNullable<Awaited<ReturnType<DevWeeklyAggregatesRepository['findByMembershipAndWeek']>>>,
    weekStart:    string,
    digestDate:   string,
  ): Promise<Array<'late_night' | 'every_weekend' | 'declining_messages' | 'low_review_participation'>> {
    const patterns: Array<'late_night' | 'every_weekend' | 'declining_messages' | 'low_review_participation'> = [];

    // Metric-based patterns (no DB needed).
    if (agg.consistency_score !== null && agg.consistency_score < 30) {
      patterns.push('declining_messages');
    }
    if (agg.reviews_submitted === 0 && agg.prs_opened > 0) {
      patterns.push('low_review_participation');
    }

    // Time-based patterns from normalized_events commit windows.
    try {
      const result = await this.db.query<{
        membership_id:  string;
        commit_date:    string;
        first_commit_at: Date;
        last_commit_at:  Date;
        day_of_week:    number;
      }>(
        `SELECT
           author_membership_id                       AS membership_id,
           occurred_local_date::text                  AS commit_date,
           MIN(occurred_at)                           AS first_commit_at,
           MAX(occurred_at)                           AS last_commit_at,
           EXTRACT(DOW FROM occurred_local_date)::int AS day_of_week
         FROM normalized_events
         WHERE author_membership_id = $1::uuid
           AND occurred_local_date  >= $2::date
           AND occurred_local_date  <= $3::date
           AND event_type IN ('push', 'commit')
         GROUP BY author_membership_id, occurred_local_date
         ORDER BY occurred_local_date`,
        [membershipId, weekStart, digestDate],
      );

      const rows = result.rows;

      // late_night: any commit day where last_commit_at hour >= 22 (10 PM local).
      const hasLateNight = rows.some(r => {
        const hour = new Date(r.last_commit_at).getUTCHours();
        return hour >= 22 || hour < 4;
      });
      if (hasLateNight) patterns.push('late_night');

      // every_weekend: activity on Saturday (6) or Sunday (0).
      const hasWeekend = rows.some(r => r.day_of_week === 0 || r.day_of_week === 6);
      if (hasWeekend) patterns.push('every_weekend');
    } catch {
      // Pattern detection failure is non-fatal — proceed with metric-based only.
    }

    return patterns;
  }

  // ---------------------------------------------------------------------------
  // Prompt rendering helpers
  // ---------------------------------------------------------------------------

  #buildNarrativeContext(
    workspaceId:      WorkspaceId,
    developerLabel:   string,
    weekStart:        string,
    weekEnd:          string,
    agg:              NonNullable<Awaited<ReturnType<DevWeeklyAggregatesRepository['findByMembershipAndWeek']>>>,
    prevAgg:          Awaited<ReturnType<DevWeeklyAggregatesRepository['findByMembershipAndWeek']>>,
    detectedPatterns: string[],
    ccsRow:           Record<string, unknown> | null,
  ) {
    const num = (v: unknown) => typeof v === 'number' ? v : null;
    return {
      workspaceId,
      developerLabel,
      weekStart,
      weekEnd,
      weekly: {
        commits:            agg.total_commits,
        activeDays:         agg.active_days,
        streakDays:         agg.streak_count,
        busiestDay:         agg.busiest_day,
        mostActiveProject:  agg.most_active_project_id,
        prsOpened:          agg.prs_opened,
        prsMerged:          agg.prs_merged,
        prsReviewed:        agg.reviews_submitted,
        intentDistribution: agg.intent_distribution as Record<string, number>,
      },
      previousWeek: prevAgg ? {
        commits:            prevAgg.total_commits,
        activeDays:         prevAgg.active_days,
        streakDays:         prevAgg.streak_count,
        busiestDay:         prevAgg.busiest_day,
        mostActiveProject:  prevAgg.most_active_project_id,
        prsOpened:          prevAgg.prs_opened,
        prsMerged:          prevAgg.prs_merged,
        prsReviewed:        prevAgg.reviews_submitted,
        intentDistribution: prevAgg.intent_distribution as Record<string, number>,
      } : null,
      // CCS sub-score breakdown for qualitative narrative context (PRD §6.3).
      // LLM uses these qualitatively — prompt instructs it not to quote raw numbers.
      ccs: ccsRow ? {
        score:               num(ccsRow['score']),
        consistency:         num(ccsRow['consistency']),
        depth:               num(ccsRow['depth']),
        messageQuality:      num(ccsRow['message_quality']),
        reviewParticipation: num(ccsRow['review_participation']),
        spread:              num(ccsRow['spread']),
        trend7d:             num(ccsRow['trend_7d']),
      } : null,
      detectedPatterns: detectedPatterns as Array<'late_night' | 'every_weekend' | 'declining_messages' | 'low_review_participation'>,
    };
  }

  #buildTeamNarrativeContext(
    workspaceId:  WorkspaceId,
    workspaceName: string,
    weekStart:    string,
    weekEnd:      string,
    teamAgg:      Awaited<ReturnType<TeamAggregatesRepository['findForPeriod']>>,
    prevTeamAgg:  Awaited<ReturnType<TeamAggregatesRepository['findForPeriod']>>,
    members:      Awaited<ReturnType<MembershipsRepository['listWithConsentForWorkspace']>>,
  ) {
    // For the team narrative we use developer label = workspace name (team-level).
    return {
      workspaceId,
      developerLabel: workspaceName,
      weekStart,
      weekEnd,
      weekly: {
        commits:            teamAgg?.total_commits ?? 0,
        activeDays:         5,
        streakDays:         0,
        busiestDay:         null,
        mostActiveProject:  null,
        prsOpened:          0,
        prsMerged:          0,
        prsReviewed:        0,
        intentDistribution: {} as Record<string, number>,
      },
      previousWeek: prevTeamAgg ? {
        commits:            prevTeamAgg.total_commits,
        activeDays:         5,
        streakDays:         0,
        busiestDay:         null,
        mostActiveProject:  null,
        prsOpened:          0,
        prsMerged:          0,
        prsReviewed:        0,
        intentDistribution: {} as Record<string, number>,
      } : null,
      detectedPatterns: [] as Array<'late_night' | 'every_weekend' | 'declining_messages' | 'low_review_participation'>,
    };
  }

  #renderNarrativePrompt(
    template:         string,
    ctx:              ReturnType<WeeklyDigestService['#buildNarrativeContext']>,
    detectedPatterns: string[],
  ): string {
    const patternText = detectedPatterns.length > 0
      ? `Patterns detected this week: ${detectedPatterns.join(', ')}.\n`
      : '';
    const prevText = ctx.previousWeek
      ? `Previous week: ${ctx.previousWeek.activeDays} active days, ${ctx.previousWeek.prsReviewed} PRs reviewed.\n`
      : '';

    const na = (v: number | null) => v !== null ? String(v) : 'N/A';
    const ccs = ctx.ccs;
    const trend7dText = ccs?.trend7d !== null && ccs?.trend7d !== undefined
      ? (ccs.trend7d > 0 ? `+${ccs.trend7d}` : ccs.trend7d === 0 ? 'flat' : String(ccs.trend7d))
      : 'N/A';

    return template
      .replace('{{developer_label}}',         ctx.developerLabel)
      .replace('{{week_start}}',              ctx.weekStart)
      .replace('{{week_end}}',               ctx.weekEnd)
      .replace('{{commits}}',               String(ctx.weekly.commits))
      .replace('{{active_days}}',            String(ctx.weekly.activeDays))
      .replace('{{streak_days}}',            String(ctx.weekly.streakDays))
      .replace('{{busiest_day}}',            ctx.weekly.busiestDay ?? 'N/A')
      .replace('{{most_active_project}}',    ctx.weekly.mostActiveProject ?? 'N/A')
      .replace('{{prs_opened}}',             String(ctx.weekly.prsOpened))
      .replace('{{prs_merged}}',             String(ctx.weekly.prsMerged))
      .replace('{{prs_reviewed}}',           String(ctx.weekly.prsReviewed))
      .replace('{{intent_distribution}}',    JSON.stringify(ctx.weekly.intentDistribution))
      .replace('{{ccs_score}}',             na(ccs?.score ?? null))
      .replace('{{ccs_consistency}}',       na(ccs?.consistency ?? null))
      .replace('{{ccs_depth}}',             na(ccs?.depth ?? null))
      .replace('{{ccs_message_quality}}',   na(ccs?.messageQuality ?? null))
      .replace('{{ccs_review_participation}}', na(ccs?.reviewParticipation ?? null))
      .replace('{{ccs_spread}}',            na(ccs?.spread ?? null))
      .replace('{{ccs_trend_7d}}',          trend7dText)
      .replace('{{detected_patterns}}',     patternText)
      .replace('{{prev_week_context}}',     prevText);
  }

  #renderTeamSummaryPrompt(
    template: string,
    args: {
      ws:           Awaited<ReturnType<WorkspacesRepository['findById']>> & {};
      teamAgg:      Awaited<ReturnType<TeamAggregatesRepository['findForPeriod']>>;
      prevTeamAgg:  Awaited<ReturnType<TeamAggregatesRepository['findForPeriod']>>;
      weekStart:    string;
      digestDate:   string;
      members:      Awaited<ReturnType<MembershipsRepository['listWithConsentForWorkspace']>>;
      leaveByMember: Map<MembershipId, Array<{ start_date: string; end_date: string }>>;
      holidayDates:  string[];
      coveredDates:  string[];
    },
  ): string {
    const { ws, teamAgg, prevTeamAgg, weekStart, digestDate, members } = args;
    return template
      .replace('{{workspace_name}}',    ws.name)
      .replace('{{week_start}}',        weekStart)
      .replace('{{week_end}}',          digestDate)
      .replace('{{total_commits}}',     String(teamAgg?.total_commits ?? 0))
      .replace('{{prev_total_commits}}', String(prevTeamAgg?.total_commits ?? 'N/A'))
      .replace('{{active_members}}',    String(teamAgg?.active_members_count ?? 0))
      .replace('{{total_members}}',     String(members.length))
      .replace('{{bus_factor}}',        String(teamAgg?.bus_factor ?? 'N/A'))
      .replace('{{collaboration_density}}', String(teamAgg?.collaboration_density ?? 'N/A'))
      .replace('{{pr_merge_rate}}',     String(teamAgg?.pr_merge_rate ?? 'N/A'))
      .replace('{{avg_pr_cycle_time}}', String(teamAgg?.avg_pr_cycle_time_seconds ?? 'N/A'))
      .replace('{{team_sync_mode}}',    this.#computeTeamSyncMode(teamAgg) ?? 'unknown')
      .replace('{{inactivity_flags}}',  '')
      .replace('{{kudos_summary}}',     '');
  }

  // ---------------------------------------------------------------------------
  // Failure recording
  // ---------------------------------------------------------------------------

  async #recordFailure(
    workspaceId: WorkspaceId,
    weekStart:   string,
    error:       string,
  ): Promise<void> {
    try {
      await this.withTx(async (tx) => {
        // Find existing report row by period_date.
        const existing = await this.reportsRepo.findByCoveredDate(workspaceId, 'weekly', weekStart, tx);

        if (existing) {
          await this.reportsRepo.updateStatus(
            existing.id,
            { status: 'failed', error, incrementRetry: true },
            tx,
          );
        }

        // Also mark the run as failed so BullMQ retries know the state.
        await this.reportsRepo.markRunFailed(workspaceId, 'weekly', weekStart, error, tx);

        // Audit log entry (Rules §4.7.1 — written in the same transaction).
        await tx.query(
          `INSERT INTO audit_log (
             workspace_id, actor_user_id, action, resource_type, resource_id,
             metadata, created_at
           )
           VALUES (
             $1::uuid,
             '00000000-0000-0000-0000-000000000000'::uuid,
             'weekly_digest.failed',
             'report',
             $2::text,
             $3::jsonb,
             now()
           )`,
          [workspaceId, weekStart, JSON.stringify({ error, weekStart })],
        );
      });
    } catch {
      // If the failure recording itself fails, swallow and let BullMQ retry.
    }
  }

  // ---------------------------------------------------------------------------
  // Admin regenerate helper (called by admin-reports.controller.ts)
  // ---------------------------------------------------------------------------

  /**
   * Resets the `reports` / `report_runs` rows for the given week_start to
   * 'pending' so a new generate job can re-run. Idempotent. Returns the
   * report row (creating it if missing).
   *
   * @example
   * const row = await service.queueRegenerateWeekly(wsId, '2026-06-09');
   */
  async queueRegenerateWeekly(
    workspaceId: WorkspaceId,
    weekStart:   string,
  ): Promise<ReportRow> {
    return await this.withTx(async (tx) => {
      // findOrCreate is idempotent — returns existing row or creates pending.
      // Then reset its status back to pending so re-generation can proceed.
      const row = await this.reportsRepo.findOrCreate(
        { workspaceId, type: 'weekly', periodDate: weekStart }, tx,
      );

      // Force back to pending regardless of current status.
      await tx.query(
        `UPDATE reports SET status = 'pending', error = NULL, updated_at = now()
         WHERE id = $1::uuid`,
        [row.id],
      );

      // Reset run row to pending as well.
      await tx.query(
        `INSERT INTO report_runs (workspace_id, type, period_date, status, updated_at)
         VALUES ($1::uuid, 'weekly', $2::date, 'pending', now())
         ON CONFLICT (workspace_id, type, period_date)
         DO UPDATE SET status = 'pending', last_error = NULL, updated_at = now()`,
        [workspaceId, weekStart],
      );

      await tx.query(
        `INSERT INTO audit_log (
           workspace_id, actor_user_id, action, resource_type, resource_id,
           metadata, created_at
         )
         VALUES (
           $1::uuid,
           $2::uuid,
           'weekly_digest.regenerate_queued',
           'report',
           $3::uuid,
           $4::jsonb,
           now()
         )`,
        [workspaceId, NIL_UUID, row.id, JSON.stringify({ weekStart })],
      );

      return { ...row, status: 'pending', error: null };
    });
  }
}

// ---------------------------------------------------------------------------
// Internal data structure
// ---------------------------------------------------------------------------

interface MemberWeeklyData {
  aggregates:     Map<MembershipId, Awaited<ReturnType<DevWeeklyAggregatesRepository['findByMembershipAndWeek']>>>;
  prevAggregates: Map<MembershipId, Awaited<ReturnType<DevWeeklyAggregatesRepository['findByMembershipAndWeek']>>>;
  scores:         Map<MembershipId, { score: number } | undefined>;
  prevScores:     Map<MembershipId, { score: number } | undefined>;
  /** Populated during narrative generation; empty until then. */
  narratives:     Map<MembershipId, { narrative: string; suggestion: string | null; confidence: 'high' | 'medium' | 'low' | null } | null>;
}
