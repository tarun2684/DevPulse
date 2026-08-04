/**
 * ReportsService — Module 5.1 Daily Report Engine.
 *
 * Orchestrates daily report generation (PRD §5.1, §5.2, §5.3, §5.5):
 *
 *   1. Compute the `period_date` this report covers — the previous
 *      workspace-local calendar day, or the most recent active (working,
 *      non-holiday) day when `weekend_skip` is set (shared/utils/schedule.ts).
 *   2. Idempotency gate via `report_runs` — re-running for the same
 *      (workspace, type, period_date) never creates duplicates (Rules §5.2.5).
 *   3. status: pending -> generating -> delivered | failed (state machine
 *      enforced via ReportsRepository.updateStatus).
 *   4. Consent-guarded composition of report_sections:
 *        - header            (workspace/period metadata, no consent)
 *        - per_member        (one row per developer with metrics_consent='full')
 *        - aggregate         (rollup of developers without individual consent)
 *        - project_summary   (no consent — project-level data)
 *        - highlight         (single most notable positive signal)
 *        - risk_flags        (Module 4 insights, severity warning/critical)
 *   5. On failure: write `error` to the report row, write an audit_log entry
 *      (Module 11) so admins are notified, and increment retry_count. BullMQ
 *      handles the actual retry scheduling (3 attempts, exponential backoff —
 *      configured in reports.worker.ts).
 *
 * Consent (Rules §4): this is a background worker with no authenticated
 * viewer. We construct a synthetic ViewerContext with role='manager' and a
 * membershipId that cannot match any real subject (a nil UUID), so
 * ConsentGuard.buildDecisionMap() always evaluates the "viewer != subject"
 * branch of the decision table — i.e. exactly the rules that govern what a
 * manager is allowed to see in the digest. Individual data is included in
 * `per_member` sections ONLY for subjects whose decision is 'full'; everyone
 * else is folded into the nameless `aggregate` section (Rules §4.3).
 */

import { AppError } from '../../shared/errors/codes.js';
import {
  toWorkspaceDate,
  isMemberOnLeave,
  resolveReportCoverage,
  weekendRollupCoveredDates,
  type ReportCoverageDecision,
} from '../../shared/utils/schedule.js';
import type { DatabaseTransaction } from '../../shared/db/types.js';
import type { WorkspaceId, MembershipId, UserId } from '../../shared/types/branded.js';
import type { ViewerContext } from '../consent/consent.guard.js';
import type { ConsentGuard } from '../consent/consent.guard.js';
import type { AuditRepository } from '../audit/audit.repository.js';
import type { WorkspacesRepository, WorkspaceRow } from '../workspaces/workspaces.repository.js';
import type { HolidayCalendarRepository } from '../report-schedule/holiday-calendar.repository.js';
import type { PlanResolver } from '../../shared/billing/plan-limits.js';
import {
  ReportsRepository,
  type ReportRow,
  type ReportRowWithCounts,
  type ReportSectionRow,
  type ReportId,
  type ReportType,
  type SoftDeletedReportRow,
} from './reports.repository.js';
import type {
  ReportDetail,
  ReportSummary,
  ReportsListQuery,
  DeleteReportResponse,
} from './reports.schemas.js';
import { AuditActionType } from '../audit/types.js';

/** Synthetic membership ID that never matches a real subject (Rules §4.2 note above). */
const SYSTEM_VIEWER_MEMBERSHIP_ID = '00000000-0000-0000-0000-000000000000' as MembershipId;

export type GenerateResult =
  | { status: 'delivered'; reportId: ReportId }
  | { status: 'suppressed'; reason: string }
  | { status: 'skipped'; reason: string; reportId: ReportId }
  | { status: 'failed'; error: string };

export class ReportsService {
  constructor(
    private readonly reportsRepo:   ReportsRepository,
    private readonly workspacesRepo: WorkspacesRepository,
    private readonly holidayRepo:   HolidayCalendarRepository,
    private readonly consentGuard:  ConsentGuard,
    private readonly auditRepo:     AuditRepository,
    private readonly withTx:        DatabaseTransaction,
    private readonly planResolver:  PlanResolver,
  ) {}

  // ──────────────────────────────────────────────────────────────────────────
  // Generation (called by reports.daily.generate worker)
  // ──────────────────────────────────────────────────────────────────────────

  /**
   * Generates (or replays) the daily report for `workspaceId` covering
   * `periodDate` (workspace-local 'YYYY-MM-DD', already resolved by the
   * caller via {@link resolvePeriodDate}).
   *
   * Idempotent: if `report_runs.status = 'complete'` for this
   * (workspace, type, periodDate), returns the existing report without doing
   * any work. If `reports.status = 'delivered'` already, same.
   *
   * @example
   * const result = await service.generateDailyReport(wsId, '2026-06-13');
   * // { status: 'delivered', reportId: '...' }
   */
  async generateDailyReport(workspaceId: WorkspaceId, periodDate: string): Promise<GenerateResult> {
    const type: ReportType = 'daily';

    const ws = await this.workspacesRepo.findById(workspaceId);
    if (!ws || ws.deleted_at) throw new AppError('WORKSPACE_NOT_FOUND', { workspaceId });

    // Idempotency gate (Rules §5.2.5) — bail out before doing any work if a
    // prior attempt already completed this exact (workspace, type, date).
    const existingRun = await this.reportsRepo.findRun(workspaceId, type, periodDate);
    if (existingRun?.status === 'complete' && existingRun.report_id) {
      return { status: 'delivered', reportId: existingRun.report_id };
    }
    if (existingRun?.status === 'skipped' && existingRun.report_id) {
      return { status: 'skipped', reason: existingRun.skip_reason ?? 'plan_not_eligible', reportId: existingRun.report_id };
    }

    // Plan gate (PRD §5.2/§12.1): daily reports are Starter and Growth only —
    // Free-plan workspaces get weekly reports only (Module 6). Write a
    // 'skipped' reports/report_runs row (mirrors migration 0030's forecasting
    // 'plan_not_eligible' precedent) so report history shows why no digest
    // was generated, then bail out before any section composition.
    const plan = await this.planResolver.resolvePlan(workspaceId);
    if (plan === 'free') {
      const reportId = await this.withTx(async (tx) => {
        await this.reportsRepo.findOrCreateRun({ workspaceId, type, periodDate }, tx);
        const reportRow = await this.reportsRepo.findOrCreate({ workspaceId, type, periodDate }, tx);
        const skipped = await this.reportsRepo.updateStatus(
          reportRow.id, { status: 'skipped', skipReason: 'plan_not_eligible' }, tx,
        );
        await this.reportsRepo.markRunSkipped(workspaceId, type, periodDate, skipped.id, 'plan_not_eligible', tx);
        return skipped.id;
      });
      return { status: 'skipped', reason: 'plan_not_eligible', reportId };
    }

    // Weekend/holiday suppression + roll-up decision (PRD §5.5).
    const holidayRows = await this.holidayRepo.listForWorkspace(workspaceId, null, null);
    const holidayDates   = holidayRows.map(h => h.date);
    const holidayReasons = Object.fromEntries(holidayRows.map(h => [h.date, h.reason]));
    const hasActivity   = await this.reportsRepo.hasActivityOnDate(workspaceId, periodDate);

    const decision = resolveReportCoverage({
      isoDate:        periodDate,
      timezone:       ws.timezone,
      workingDays:    ws.working_days,
      holidayDates,
      holidayReasons,
      weekendSkip:    ws.weekend_skip,
      hasActivity,
    });

    if (decision.action === 'skip') {
      // PRD §5.5: no `reports` row is created for a skipped day. Record the
      // run as 'complete' with no report_id so the idempotency gate and the
      // trigger job never re-attempt this date (Rules §5.2.5, §12.8).
      await this.withTx(async (tx) => {
        await this.reportsRepo.findOrCreateRun({ workspaceId, type, periodDate }, tx);
        await tx.query(
          `UPDATE report_runs SET status = 'complete', covered_dates = $4::date[], finished_at = now(), updated_at = now()
           WHERE workspace_id = $1::uuid AND type = $2::text AND period_date = $3::date`,
          [workspaceId, type, periodDate, [periodDate]],
        );
      });
      return { status: 'suppressed', reason: decision.reason };
    }

    if (decision.action === 'hold') {
      // PRD §5.5: weekend day with activity, weekend_skip = true — do not
      // generate a report for this date. Its activity will be aggregated
      // into the following Monday's report (covered_dates includes this
      // date). Mark the run 'complete' with no report yet — the Monday run
      // links report_id once it generates (markRunRolledForward).
      await this.withTx(async (tx) => {
        await this.reportsRepo.findOrCreateRun({ workspaceId, type, periodDate }, tx);
        await tx.query(
          `UPDATE report_runs SET status = 'complete', updated_at = now()
           WHERE workspace_id = $1::uuid AND type = $2::text AND period_date = $3::date`,
          [workspaceId, type, periodDate],
        );
      });
      return { status: 'suppressed', reason: decision.reason };
    }

    // PRD §5.5: if `periodDate` is Monday and the immediately preceding
    // Saturday/Sunday were 'held' (weekend_skip + activity, not yet
    // absorbed into a report), extend coveredDates to [Sat, Sun, Mon] so
    // their activity is rolled into this report instead of being lost.
    const extendedDecision = await this.#extendWithHeldWeekend(workspaceId, type, decision);

    const { sections, metadata } = await this.#buildReport(ws, extendedDecision);

    try {
      let reportId: ReportId = '' as ReportId;
      await this.withTx(async (tx) => {
        await this.reportsRepo.findOrCreateRun({ workspaceId, type, periodDate }, tx);
        await this.reportsRepo.markRunStarted(workspaceId, type, periodDate, tx);

        const reportRow = await this.reportsRepo.findOrCreate({ workspaceId, type, periodDate }, tx);
        await this.reportsRepo.updateStatus(reportRow.id, { status: 'generating' }, tx);
        await this.reportsRepo.replaceSections(reportRow.id, sections, tx);
        await this.reportsRepo.updateMetadata(
          reportRow.id, { metadata, coveredDates: extendedDecision.coveredDates }, tx,
        );
        const delivered = await this.reportsRepo.updateStatus(
          reportRow.id, { status: 'delivered', generatedAt: new Date() }, tx,
        );

        await this.reportsRepo.markRunComplete(workspaceId, type, periodDate, delivered.id, extendedDecision.coveredDates, tx);

        // If this is a Monday report that rolled forward held Saturday/Sunday
        // activity, link those days' report_runs to this report too (PRD
        // §5.5 — "carefully handle activity dates so commits do not appear
        // twice across Saturday's, Sunday's, and Monday's reports": the
        // Sat/Sun runs stay 'complete' with no independent report row, but
        // now point at the Monday report for traceability).
        for (const rolledDate of extendedDecision.coveredDates) {
          if (rolledDate === periodDate) continue;
          await this.reportsRepo.markRunRolledForward(workspaceId, type, rolledDate, delivered.id, extendedDecision.coveredDates, tx);
        }

        reportId = delivered.id;
      });

      return { status: 'delivered', reportId };
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Unknown error during report generation';
      await this.#recordFailure(workspaceId, type, periodDate, message);
      return { status: 'failed', error: message };
    }
  }

  /**
   * PRD §5.5: if `decision.periodDate` is a Monday, checks whether the
   * immediately preceding Saturday and/or Sunday were 'held' — i.e. their
   * `report_runs` row is 'complete' with `report_id IS NULL` (weekend_skip
   * was true, they had activity, and resolveReportCoverage returned 'hold'
   * for them, but no report has absorbed them yet). If so, extends
   * `coveredDates` to include those dates so Monday's report rolls forward
   * their activity. A non-Monday `periodDate`, or one with no held
   * predecessors, is returned unchanged.
   */
  async #extendWithHeldWeekend(
    workspaceId: WorkspaceId,
    type: ReportType,
    decision: Extract<ReportCoverageDecision, { action: 'generate' }>,
  ): Promise<Extract<ReportCoverageDecision, { action: 'generate' }>> {
    const isMonday = new Date(`${decision.periodDate}T00:00:00Z`).getUTCDay() === 1;
    if (!isMonday) return decision;

    const candidates = weekendRollupCoveredDates(decision.periodDate).slice(0, 2); // [Saturday, Sunday]
    const heldDates: string[] = [];
    for (const candidate of candidates) {
      const run = await this.reportsRepo.findRun(workspaceId, type, candidate);
      if (run?.status === 'complete' && !run.report_id) {
        heldDates.push(candidate);
      }
    }
    if (heldDates.length === 0) return decision;

    return { ...decision, coveredDates: [...heldDates, ...decision.coveredDates] };
  }

  /**
   * Records a generation failure: transitions the `reports` row (if it
   * exists) to 'failed' with the error message and increments retry_count,
   * marks the `report_runs` row 'failed', and writes a Module 11 audit_log
   * entry so admins are notified — all in one transaction (Rules §4.7.1,
   * §13.8). BullMQ's own retry (configured in reports.worker.ts) re-invokes
   * generateDailyReport on the next attempt.
   */
  async #recordFailure(workspaceId: WorkspaceId, type: ReportType, periodDate: string, error: string): Promise<void> {
    await this.withTx(async (tx) => {
      await this.reportsRepo.findOrCreateRun({ workspaceId, type, periodDate }, tx);
      await this.reportsRepo.markRunFailed(workspaceId, type, periodDate, error, tx);

      const reportRow = await this.reportsRepo.findOrCreate({ workspaceId, type, periodDate }, tx);
      await this.reportsRepo.updateStatus(
        reportRow.id, { status: 'failed', error, incrementRetry: true }, tx,
      );

      await this.auditRepo.insert(
        {
          workspaceId,
          actorUserId: null,
          actionType:  'report.generation_failed',
          targetType:  'report',
          targetId:    reportRow.id,
          priorState:  null,
          newState:    { status: 'failed', error, period_date: periodDate, type },
          metadata:    { source: 'reports.daily.generate' },
        },
        tx,
      );
    });
  }

  /**
   * Builds the `reports` row data and all `report_sections` for a workspace
   * covering `decision.coveredDates`. Performs the consent decision lookup
   * and per-member / aggregate split (Rules §4.2, §4.3). Does NOT write to
   * the database.
   *
   * PRD §5.5: `decision.coveredDates` is either `[periodDate]` for a normal
   * day, or `[Saturday, Sunday, Monday]` for a Monday report that rolled
   * forward held weekend activity — all source-data queries aggregate across
   * the full set so a date's activity is counted in exactly one report.
   */
  async #buildReport(
    ws: WorkspaceRow,
    decision: Extract<ReportCoverageDecision, { action: 'generate' }>,
  ): Promise<{
    sections: Array<{ sectionKey: ReportSectionRow['section_key']; payload: Record<string, unknown>; ordinal: number }>;
    metadata: { holiday: boolean; holidayReason: string | null; coveredDates: string[]; leave: Array<{ membershipId: string; startDate: string; endDate: string }> };
  }> {
    const workspaceId  = ws.id;
    const periodDate   = decision.periodDate;
    const coveredDates = decision.coveredDates;

    const [memberRows, projectRows, riskFlagRows, summaryRows, leaveRows] = await Promise.all([
      this.reportsRepo.findMemberDailyData(workspaceId, coveredDates),
      this.reportsRepo.findProjectSummary(workspaceId, coveredDates),
      this.reportsRepo.findRiskFlags(workspaceId, coveredDates),
      this.reportsRepo.findMemberSummaries(workspaceId, coveredDates),
      this.reportsRepo.findLeaveForDate(workspaceId, coveredDates),
    ]);

    const summaryByMembership = new Map(summaryRows.map(r => [r.subject_id, r.body]));
    const leaveRanges = new Map<MembershipId, Array<{ start_date: string; end_date: string }>>();
    for (const l of leaveRows) {
      const arr = leaveRanges.get(l.membership_id) ?? [];
      arr.push({ start_date: l.start_date, end_date: l.end_date });
      leaveRanges.set(l.membership_id, arr);
    }

    // Synthetic manager-equivalent viewer (see module doc comment).
    const systemViewer: ViewerContext = {
      membershipId: SYSTEM_VIEWER_MEMBERSHIP_ID,
      userId:       'system',
      role:         'manager',
      workspaceId,
    };
    const decisionMap = await this.consentGuard.buildDecisionMap(
      systemViewer, memberRows.map(m => m.membership_id), 'metrics',
    );

    // Per-developer Module 8 anomaly flags, keyed by subject (membership) id —
    // attached to each consented per_member row below. Non-consented
    // developers never appear in per_member, so their flags simply never
    // surface here (Rules §4.3); they may still surface workspace-wide via
    // risk_flags with subjectName redacted.
    const memberFlagsBySubject = new Map<string, Array<{ severity: 'warning' | 'critical'; body: string }>>();
    for (const f of riskFlagRows) {
      if (f.subject_type !== 'developer' || f.type !== 'anomaly') continue;
      const onLeaveForFlagDate = isMemberOnLeave(f.period_date, leaveRanges.get(f.subject_id as MembershipId) ?? []);
      if (onLeaveForFlagDate) continue;
      const arr = memberFlagsBySubject.get(f.subject_id) ?? [];
      arr.push({ severity: f.severity as 'warning' | 'critical', body: f.body });
      memberFlagsBySubject.set(f.subject_id, arr);
    }

    const perMemberSections: Array<{ sectionKey: 'per_member'; payload: Record<string, unknown>; ordinal: number }> = [];
    const aggregateRollup = { memberCount: 0, totalCommits: 0, linesAdded: 0, linesRemoved: 0, prsOpened: 0, prsMerged: 0 };

    // header KPIs (PRD §5.2): summed across ALL active developers regardless
    // of consent — these are workspace-aggregate counts, not individual data.
    let activeMemberCount = 0;
    let headerTotalCommits = 0;
    let headerTotalLinesChanged = 0;

    let ordinal = 1; // 0 reserved for 'header'
    for (const m of memberRows) {
      const decision = decisionMap.get(m.membership_id);
      // PRD §5.5: per_member's `onLeave` flag is independent of the leave
      // suppression below — it's governed by consent only, and reflects
      // whether the member is on leave on the report's anchor date.
      const onLeave = isMemberOnLeave(periodDate, leaveRanges.get(m.membership_id) ?? []);

      if (m.total_commits > 0 || m.prs_opened > 0 || m.prs_merged > 0 || m.reviews_submitted > 0) {
        activeMemberCount += 1;
      }
      headerTotalCommits      += m.total_commits;
      headerTotalLinesChanged += m.lines_added + m.lines_removed;

      if (decision === 'full') {
        const scoreBreakdown = m.score === null ? null : {
          consistency:         m.consistency ?? 0,
          depth:               m.depth ?? 0,
          messageQuality:      m.message_quality ?? 0,
          reviewParticipation: m.review_participation ?? 0,
          spread:              m.spread ?? 0,
        };
        perMemberSections.push({
          sectionKey: 'per_member',
          ordinal: ordinal++,
          payload: {
            membershipId:     m.membership_id,
            fullName:         m.full_name,
            score:            m.score,
            scoreBreakdown,
            totalCommits:     m.total_commits,
            linesAdded:       m.lines_added,
            linesRemoved:     m.lines_removed,
            filesTouched:     m.files_touched,
            projectsTouched:  m.projects_touched,
            prsOpened:        m.prs_opened,
            prsMerged:        m.prs_merged,
            reviewsSubmitted: m.reviews_submitted,
            activeWorkingWindow: {
              firstCommitAt: m.first_commit_at?.toISOString() ?? null,
              lastCommitAt:  m.last_commit_at?.toISOString() ?? null,
            },
            aiSummary:        summaryByMembership.get(m.membership_id) ?? null,
            flags:            memberFlagsBySubject.get(m.membership_id as string) ?? [],
            onLeave,
          },
        });
      } else {
        // 'aggregate_only' or 'blocked' — fold into the nameless rollup
        // (Rules §4.3 — no individual data for non-consented developers).
        aggregateRollup.memberCount  += 1;
        aggregateRollup.totalCommits += m.total_commits;
        aggregateRollup.linesAdded   += m.lines_added;
        aggregateRollup.linesRemoved += m.lines_removed;
        aggregateRollup.prsOpened    += m.prs_opened;
        aggregateRollup.prsMerged    += m.prs_merged;
      }
    }

    // project_summary
    const projectSummarySection = {
      sectionKey: 'project_summary' as const,
      ordinal: ordinal++,
      payload: {
        projects: projectRows.map(p => ({
          projectId:             p.project_id,
          name:                  p.name,
          totalCommits:          p.total_commits,
          totalLinesChanged:     p.total_lines_changed,
          activeContributors:    p.active_contributors,
          prsOpened:             p.prs_opened,
          prsMerged:             p.prs_merged,
          avgPrCycleTimeSeconds: p.avg_pr_cycle_time_seconds,
          oldestOpenPrAgeDays:   p.oldest_open_pr_age_days,
        })),
      },
    };

    // highlight_of_the_day (PRD §5.2): top project by velocity, and
    // separately the top contributor by Commit Context Score IF consented.
    const highlight = this.#pickHighlights(perMemberSections, projectRows);

    // risk_flags: resolve subject names for consented developer subjects;
    // project/team subjects have no consent gating. PRD §5.5: an 'anomaly'
    // flag about a developer who was on leave on the flag's own date is
    // suppressed entirely — their absence is explained by leave, not a risk.
    const projectNameById = new Map(projectRows.map(p => [p.project_id, p.name]));
    const memberNameById  = new Map(memberRows.map(m => [m.membership_id as string, m.full_name]));
    const flags = riskFlagRows
      .filter(f => {
        if (f.subject_type !== 'developer' || f.type !== 'anomaly') return true;
        const onLeaveForFlagDate = isMemberOnLeave(f.period_date, leaveRanges.get(f.subject_id as MembershipId) ?? []);
        return !onLeaveForFlagDate;
      })
      .map(f => {
        let subjectName: string | null = null;
        if (f.subject_type === 'project') {
          subjectName = projectNameById.get(f.subject_id) ?? null;
        } else if (f.subject_type === 'developer') {
          const subjDecision = decisionMap.get(f.subject_id as MembershipId);
          subjectName = subjDecision === 'full' ? (memberNameById.get(f.subject_id) ?? null) : null;
        } else if (f.subject_type === 'pull_request') {
          // PR title is metadata, not source code (Rules §5.7.1) — never
          // consent-gated. Read from detail.title rather than a separate
          // pull_requests lookup (already carried by every PR anomaly's
          // detail, Module 8.3).
          subjectName = typeof f.detail?.title === 'string' ? f.detail.title : null;
        }

        // Module 8.4 project anomalies and Module 8.3 PR anomalies: build a
        // richer, detail-aware body instead of the generic SQL-synthesized
        // "<type> anomaly detected" placeholder. Other anomaly types and AI
        // insights keep their existing body unchanged.
        const body = f.subject_type === 'project' && f.detail
          ? this.#buildProjectAnomalyBody(f.anomaly_type, f.detail, subjectName, decisionMap, memberNameById)
          : f.subject_type === 'pull_request' && f.detail
            ? this.#buildPullRequestAnomalyBody(f.anomaly_type, f.detail, decisionMap, memberNameById)
            : f.body;

        return {
          subjectType: f.subject_type,
          subjectName,
          severity:    f.severity as 'warning' | 'critical',
          body,
        };
      });

    const sections: Array<{ sectionKey: ReportSectionRow['section_key']; payload: Record<string, unknown>; ordinal: number }> = [
      {
        sectionKey: 'header',
        ordinal: 0,
        payload: {
          workspaceName:     ws.name,
          periodDate,
          date:              periodDate,
          timezone:          ws.timezone,
          generatedAt:       new Date().toISOString(),
          activeMemberCount,
          totalCommits:      headerTotalCommits,
          totalLinesChanged: headerTotalLinesChanged,
        },
      },
      ...perMemberSections,
      {
        sectionKey: 'aggregate',
        ordinal: ordinal++,
        payload: {
          ...aggregateRollup,
          label: `${aggregateRollup.memberCount} non-consented developer${aggregateRollup.memberCount === 1 ? '' : 's'}`,
        },
      },
      projectSummarySection,
      {
        sectionKey: 'highlight',
        ordinal: ordinal++,
        payload: highlight,
      },
      {
        sectionKey: 'risk_flags',
        ordinal: ordinal++,
        payload: { flags },
      },
    ];

    // metadata: holiday-with-activity flag (PRD §5.5) and admin-visible
    // leave roster for the covered dates (Module 1).
    const leaveForMetadata = leaveRows.map(l => ({
      membershipId: l.membership_id as string,
      startDate:    l.start_date,
      endDate:      l.end_date,
    }));

    return {
      sections,
      metadata: {
        holiday:       decision.holiday,
        holidayReason: decision.holidayReason,
        coveredDates,
        leave:         leaveForMetadata,
      },
    };
  }

  /**
   * Builds the risk_flags body for a Module 8.4 project anomaly row,
   * replacing the generic "<type> anomaly detected" SQL placeholder with
   * the PRD §8.4-specified phrasing:
   *
   *   project_inactivity        — "<Project> has had no commits for N consecutive working days."
   *   project_contributor_drop  — "<Project>'s active contributor count dropped N% (from X to Y) compared to the prior week."
   *   project_concentration_risk — consent-aware naming (PRD §4.4 pattern):
   *       consented:     "<Developer> concentrated N% of commits on <Project>."
   *       non-consented: "one developer concentrated N% of commits on <Project>."
   *
   * concentration_risk's consent check is on `detail.membership_id` (the
   * CONCENTRATED developer) — a different membership than the anomaly's
   * own subject_id (the project itself, which has no consent gating).
   * `decisionMap` already covers every active developer in the workspace
   * (built from the full memberRows population), so the concentrated
   * developer is always present.
   */
  #buildProjectAnomalyBody(
    anomalyType: string | null,
    detail: Record<string, unknown>,
    projectName: string | null,
    decisionMap: Map<MembershipId, 'full' | 'aggregate_only' | 'blocked'>,
    memberNameById: Map<string, string>,
  ): string {
    const project = projectName ?? 'The project';

    if (anomalyType === 'project_inactivity') {
      const days = Number(detail.consecutive_working_days ?? 0);
      return `${project} has had no commits for ${days} consecutive working day${days === 1 ? '' : 's'}.`;
    }

    if (anomalyType === 'project_contributor_drop') {
      const dropPct = Number(detail.drop_pct ?? 0);
      const prior   = Number(detail.prior_active_contributors ?? 0);
      const current = Number(detail.current_active_contributors ?? 0);
      return `${project}'s active contributor count dropped ${dropPct}% (from ${prior} to ${current}) compared to the prior week.`;
    }

    if (anomalyType === 'project_concentration_risk') {
      const pct = Number(detail.concentration_pct ?? 0);
      const concentratedMembershipId = detail.membership_id as MembershipId | undefined;
      const decision = concentratedMembershipId ? decisionMap.get(concentratedMembershipId) : undefined;
      const label = decision === 'full' && concentratedMembershipId
        ? (memberNameById.get(concentratedMembershipId as string) ?? 'one developer')
        : 'one developer';
      return `${label} concentrated ${pct}% of commits on ${project}.`;
    }

    // Fallback for any other project-subject anomaly type — should not
    // normally be reached given the current type set, but never throws.
    return `${project}: ${anomalyType ?? 'anomaly'} detected.`;
  }

  /**
   * Builds the risk_flags body for a Module 8.3 PR-subject anomaly row.
   * Only pr_stale / pr_complex / pr_merged_without_review ever reach this
   * method — pr_closed_no_merge and pr_merge_conflict_detected are
   * severity='info', already excluded by findRiskFlags' WHERE
   * severity='warning' filter.
   *
   *   pr_stale                 — "Pull request "<title>" has had no review activity for N hours."
   *   pr_complex                — "Pull request "<title>" has reached N review cycles."
   *   pr_merged_without_review  — consent-aware naming (PRD §4.4 pattern):
   *       consented:     "<Developer>'s pull request "<title>" was merged without any review."
   *       non-consented: "A pull request was merged without any review: "<title>"."
   *
   * detail.author_membership_id is a SEPARATE consent concern from the
   * anomaly's own subject_id (the PR itself, which has no consent state).
   */
  #buildPullRequestAnomalyBody(
    anomalyType: string | null,
    detail: Record<string, unknown>,
    decisionMap: Map<MembershipId, 'full' | 'aggregate_only' | 'blocked'>,
    memberNameById: Map<string, string>,
  ): string {
    const title = typeof detail.title === 'string' ? detail.title : 'a pull request';

    if (anomalyType === 'pr_stale') {
      const ageHours = Number(detail.age_hours ?? 0);
      return `Pull request "${title}" has had no review activity for ${ageHours} hours.`;
    }

    if (anomalyType === 'pr_complex') {
      const cycles = Number(detail.review_cycles ?? 0);
      return `Pull request "${title}" has reached ${cycles} review cycles.`;
    }

    if (anomalyType === 'pr_merged_without_review') {
      const authorMembershipId = detail.author_membership_id as MembershipId | undefined;
      const decision = authorMembershipId ? decisionMap.get(authorMembershipId) : undefined;
      if (decision === 'full' && authorMembershipId) {
        const authorName = memberNameById.get(authorMembershipId as string) ?? 'A developer';
        return `${authorName}'s pull request "${title}" was merged without any review.`;
      }
      return `A pull request was merged without any review: "${title}".`;
    }

    // Fallback for any other PR-subject anomaly type — should not normally
    // be reached given the current type set, but never throws.
    return `Pull request "${title}": ${anomalyType ?? 'anomaly'} detected.`;
  }

  /**
   * Picks the Module 5.2 highlight_of_the_day pair: the top project by
   * velocity (total commits, tie-break merged PRs), and separately the top
   * contributor by Commit Context Score among consented per_member rows with
   * >=1 commit and a non-null score. `topContributor` is omitted (`null`)
   * when no consented developer qualifies — never falls back to naming a
   * non-consented developer (Rules §4.3, PRD §5.2).
   */
  #pickHighlights(
    perMemberSections: Array<{ payload: Record<string, unknown> }>,
    projectRows: Awaited<ReturnType<ReportsRepository['findProjectSummary']>>,
  ): { topProject: { projectId: string; name: string; body: string } | null; topContributor: { membershipId: string; fullName: string; score: number; body: string } | null } {
    const topProjectRow = projectRows
      .filter(p => p.total_commits > 0)
      .sort((a, b) => b.total_commits - a.total_commits || b.prs_merged - a.prs_merged)[0];

    const topProject = topProjectRow ? {
      projectId: topProjectRow.project_id,
      name:      topProjectRow.name,
      body:      `${topProjectRow.name} led the day with ${topProjectRow.total_commits} commit${topProjectRow.total_commits === 1 ? '' : 's'}${topProjectRow.prs_merged > 0 ? ` and ${topProjectRow.prs_merged} merged pull request${topProjectRow.prs_merged === 1 ? '' : 's'}` : ''}.`,
    } : null;

    type PerMemberPayload = { membershipId: string; fullName: string; score: number | null; totalCommits: number };
    const candidates = perMemberSections
      .map(s => s.payload as unknown as PerMemberPayload)
      .filter(p => p.totalCommits > 0 && p.score !== null);

    const topContributor = candidates.length > 0
      ? (() => {
          const top = candidates.reduce((best, c) => (c.score! > best.score! ? c : best));
          return {
            membershipId: top.membershipId,
            fullName:     top.fullName,
            score:        top.score!,
            body:         `${top.fullName} led with a Commit Context Score of ${top.score}.`,
          };
        })()
      : null;

    return { topProject, topContributor };
  }

  // ──────────────────────────────────────────────────────────────────────────
  // Read API (GET /reports, GET /reports/:id)
  // ──────────────────────────────────────────────────────────────────────────

  /**
   * Lists reports for a workspace, newest period_date first.
   * Enforces retention boundary and excludes soft-deleted reports.
   *
   * `retentionMonths` comes from `workspaces.retention_months` (default 12).
   * Reports older than `now() - retention_months` are not returned even if
   * they exist in the DB — matching the spec "not returned" requirement
   * without physically deleting rows.
   *
   * @example
   * const { items } = await service.listReports(wsId, { page_size: 20 }, undefined, 12);
   */
  async listReports(
    workspaceId:    WorkspaceId,
    query:          ReportsListQuery,
    cursorPeriodDate: string | undefined,
    retentionMonths:  number,
  ): Promise<{ items: ReportSummary[]; hasMore: boolean; last: ReportRowWithCounts | undefined }> {
    // Compute retention cutoff as an ISO date string (YYYY-MM-DD).
    const cutoff = new Date();
    cutoff.setMonth(cutoff.getMonth() - retentionMonths);
    const retentionCutoffDate = cutoff.toISOString().slice(0, 10);

    const rows = await this.reportsRepo.listForWorkspace(workspaceId, {
      type:               query.type,
      fromPeriodDate:     query.from,
      toPeriodDate:       query.to,
      status:             query.status,
      cursorPeriodDate,
      retentionCutoffDate,
      pageSize:           query.page_size + 1,
    });

    const hasMore = rows.length > query.page_size;
    const items   = rows.slice(0, query.page_size);
    const last    = items[items.length - 1];

    return { items: items.map(r => this.#toSummaryWithCounts(r)), hasMore, last };
  }

  /**
   * Returns the full report payload including sections and delivery summary.
   * Writes a `report.viewed` audit log entry in the same transaction (PRD §11.8).
   *
   * Consent note (Rules §4.2): `per_member` sections were frozen at generation
   * time. Consent is NOT re-evaluated on read. HOWEVER, if
   * `workspace_flags.pseudonymise_names` is now enabled, `fullName` fields in
   * `per_member` sections and `recipientName` fields in the delivery summary are
   * pseudonymised at read time (Rules §4.10.3).
   *
   * @example
   * const report = await service.getReportDetail(wsId, reportId, actorUserId, pseudonymise);
   */
  async getReportDetail(
    workspaceId:  WorkspaceId,
    reportId:     ReportId,
    actorUserId:  UserId,
    pseudonymise: boolean,
  ): Promise<ReportDetail> {
    const row = await this.reportsRepo.findById(reportId, workspaceId);
    // Treat deleted and missing identically — return 404 (Rules §8.2, prevents enumeration).
    if (!row || row.status === 'deleted') throw new AppError('REPORT_NOT_FOUND', { reportId });

    const [sections, deliveries] = await Promise.all([
      this.reportsRepo.findSectionsByReportId(reportId),
      this.reportsRepo.findDeliveriesByReportId(reportId),
    ]);

    // Apply pseudonym transform at read time when workspace flag is enabled.
    // Uses a stable per-membershipId pseudonym ("Developer N") keyed on the
    // first-seen order within this report — consistent for the same report view
    // but not guaranteed stable across different reports (sufficient for this
    // display purpose per PRD §14.6).
    const processedSections = pseudonymise
      ? applyPseudonymToSections(sections)
      : sections;

    // Audit: report.viewed is one of the few READ operations that is audited
    // (PRD §11.8). Write in the same transaction as no other write is happening
    // here — we use a short isolated transaction just for the audit write.
    await this.withTx(async (tx) => {
      await this.auditRepo.insert({
        workspaceId,
        actorUserId,
        actionType:  AuditActionType.REPORT_VIEWED,
        targetType:  'report',
        targetId:    reportId as string,
        priorState:  null,
        newState:    null,
        metadata:    { reportType: row.type, periodDate: row.period_date },
      }, tx);
    });

    const deliveryItems = deliveries.map(d => ({
      id:               d.id,
      recipientUserId:  d.recipient_user_id,
      recipientName:    pseudonymise ? 'Recipient' : d.recipient_name,
      channel:          d.channel,
      status:           d.status,
      errorDetail:      d.error_detail,
      attemptedAt:      d.attempted_at?.toISOString() ?? null,
      deliveredAt:      d.delivered_at?.toISOString() ?? null,
      createdAt:        d.created_at.toISOString(),
    }));

    return {
      ...this.#toSummaryFromRow(row),
      sections: processedSections.map(s => ({
        sectionKey: s.section_key,
        ordinal:    s.ordinal,
        payload:    s.payload,
      })),
      deliverySummary: deliveryItems,
    };
  }

  /**
   * Soft-deletes a report (admin-only). Sets status='deleted', records who
   * deleted it and when. Writes a `report.deleted` audit entry in the same
   * transaction (PRD §11.8, Rules §4.7.1).
   *
   * Returns the deleted report's key fields for the response body.
   * Throws REPORT_NOT_FOUND when the report doesn't exist, belongs to a
   * different workspace, or is already deleted.
   *
   * @example
   * const result = await service.deleteReport(wsId, reportId, actorUserId);
   */
  async deleteReport(
    workspaceId: WorkspaceId,
    reportId:    ReportId,
    actorUserId: UserId,
  ): Promise<DeleteReportResponse> {
    return this.withTx(async (tx) => {
      const deleted = await this.reportsRepo.softDelete(reportId, workspaceId, actorUserId as string, tx);
      if (!deleted) throw new AppError('REPORT_NOT_FOUND', { reportId });

      await this.auditRepo.insert({
        workspaceId,
        actorUserId,
        actionType: AuditActionType.REPORT_DELETED,
        targetType: 'report',
        targetId:   reportId as string,
        priorState: null,
        newState:   { status: 'deleted' },
        metadata:   { reportType: deleted.type, periodDate: deleted.period_date },
      }, tx);

      return {
        id:          deleted.id as string,
        workspaceId: deleted.workspace_id as string,
        type:        deleted.type,
        periodDate:  deleted.period_date,
        status:      'deleted' as const,
        deletedAt:   deleted.deleted_at.toISOString(),
      };
    });
  }

  // ──────────────────────────────────────────────────────────────────────────
  // Admin regenerate
  // ──────────────────────────────────────────────────────────────────────────

  /**
   * Resets the `reports` row for (workspace, type, date) to 'pending' so the
   * next reports.daily.generate run regenerates it — used by the
   * regenerate endpoint AFTER the new pending rows are created. Caller
   * enqueues a reports.daily.generate job per returned report's
   * `period_date` (NOT necessarily the requested `periodDate` — see below).
   *
   * PRD §5.5 redirect: if `periodDate` is a held weekend day (its
   * report_runs row is 'complete' with `report_id IS NULL`, meaning its
   * activity was rolled into the following Monday's report), this resets
   * the *Monday* report instead — regenerating the Saturday/Sunday alone
   * would create a duplicate report and double-count commits already
   * covered by Monday's `covered_dates`.
   *
   * @example
   * const reportId = await service.queueRegenerate(wsId, 'daily', '2026-06-12');
   */
  async queueRegenerate(workspaceId: WorkspaceId, type: ReportType, periodDate: string): Promise<ReportRow> {
    return this.withTx(async (tx) => {
      const heldRun = await this.reportsRepo.findRun(workspaceId, type, periodDate, tx);
      let targetDate = periodDate;
      if (heldRun?.status === 'complete' && !heldRun.report_id) {
        const covering = await this.reportsRepo.findByCoveredDate(workspaceId, type, periodDate, tx);
        if (covering) targetDate = covering.period_date;
      }

      const row = await this.reportsRepo.findOrCreate({ workspaceId, type, periodDate: targetDate }, tx);
      const reset = await this.reportsRepo.updateStatus(row.id, { status: 'pending' }, tx);

      // Reset the run row too so the idempotency gate doesn't short-circuit
      // the regenerate.
      await this.reportsRepo.findOrCreateRun({ workspaceId, type, periodDate: targetDate }, tx);
      await tx.query(
        `UPDATE report_runs SET status = 'pending', updated_at = now()
         WHERE workspace_id = $1::uuid AND type = $2::text AND period_date = $3::date`,
        [workspaceId, type, targetDate],
      );

      return reset;
    });
  }

  // Converts a plain ReportRow (no delivery counts) to the ReportSummary shape.
  // Used by the detail endpoint which doesn't run the delivery-count JOIN.
  #toSummaryFromRow(row: ReportRow): ReportSummary {
    return {
      id:                   row.id as string,
      workspaceId:          row.workspace_id as string,
      type:                 row.type,
      periodDate:           row.period_date,
      status:               row.status as ReportSummary['status'],
      error:                row.error,
      retryCount:           row.retry_count,
      generatedAt:          row.generated_at?.toISOString() ?? null,
      createdAt:            row.created_at.toISOString(),
      coveredDates:         row.covered_dates,
      metadata: {
        holiday:       row.metadata.holiday ?? false,
        holidayReason: row.metadata.holidayReason ?? null,
        leave:         row.metadata.leave ?? [],
      },
      skipReason:           row.skip_reason,
      artifactUrl:          row.artifact_url ?? null,
      deliveryCount:        0,
      deliveryFailureCount: 0,
    };
  }

  // Converts a ReportRowWithCounts (from the list query with delivery JOIN) to ReportSummary.
  #toSummaryWithCounts(row: ReportRowWithCounts): ReportSummary {
    return {
      ...this.#toSummaryFromRow(row),
      deliveryCount:        row.delivery_count,
      deliveryFailureCount: row.delivery_failure_count,
    };
  }
}

// ---------------------------------------------------------------------------
// Pseudonym transform helpers
// ---------------------------------------------------------------------------

/**
 * Applies stable pseudonymisation to `per_member` and `weekly_per_member`
 * section payloads when `workspace_flags.pseudonymise_names` is enabled
 * (PRD §14.6, Rules §4.10.3). Replaces each developer's `fullName` with
 * "Developer N" where N is the 1-based order of first appearance within this
 * report's sections. The mapping is keyed on `membershipId` to be consistent
 * within a single report view.
 *
 * This is a READ-TIME transform applied on top of frozen section payloads —
 * it does NOT modify the stored DB rows.
 *
 * @example
 * applyPseudonymToSections(sections)
 * // per_member payload: { ..., fullName: 'Developer 1' }
 */
export function applyPseudonymToSections(
  sections: ReportSectionRow[],
): ReportSectionRow[] {
  const memberMap = new Map<string, string>(); // membershipId -> pseudonym

  function pseudonymFor(membershipId: string): string {
    if (!memberMap.has(membershipId)) {
      memberMap.set(membershipId, `Developer ${memberMap.size + 1}`);
    }
    return memberMap.get(membershipId)!;
  }

  return sections.map(s => {
    if (s.section_key !== 'per_member' && s.section_key !== 'weekly_per_member') {
      return s;
    }
    const payload = s.payload as Record<string, unknown>;
    const membershipId = payload['membershipId'] as string | undefined;
    if (!membershipId) return s;
    return {
      ...s,
      payload: { ...payload, fullName: pseudonymFor(membershipId) },
    };
  });
}

/**
 * Resolves the `period_date` a daily report generation run should target:
 * the previous workspace-local calendar day.
 *
 * PRD §5.5: weekend/holiday skip-vs-generate-vs-hold-and-roll decisions are
 * now made per-date by {@link resolveReportCoverage} inside
 * `generateDailyReport` itself (not here) — the trigger always targets
 * "yesterday", and `generateDailyReport` decides whether that date is
 * skipped, held for a future Monday, or generates a report that may also
 * absorb a previously-held Saturday/Sunday.
 *
 * @example
 * resolvePeriodDate({ now: new Date('2026-06-15T04:00:00Z'), timezone: 'Asia/Calcutta' })
 * // Mon 2026-06-15 local -> '2026-06-14' (Sunday)
 */
export function resolvePeriodDate(input: {
  now:      Date;
  timezone: string;
}): string {
  const today = toWorkspaceDate(input.now, input.timezone);
  return prevDay(today);
}

/** Returns the ISO date string one calendar day before `isoDate`. */
function prevDay(isoDate: string): string {
  const d = new Date(`${isoDate}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10);
}
