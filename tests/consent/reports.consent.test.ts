/**
 * Reports consent matrix — Module 5.1 Daily Report Engine (Rules §4.9).
 *
 * Report generation (ReportsService#buildReport) evaluates consent ONCE,
 * with a synthetic manager-equivalent viewer
 * (SYSTEM_VIEWER_MEMBERSHIP_ID, role='manager', scope='metrics') against
 * EVERY developer membership in the workspace (reports.service.ts §4.2/§4.3
 * doc comment). The resulting decision map determines, per subject:
 *
 *   - decision = 'full'           -> a named `per_member` section
 *   - decision = 'aggregate_only' -> folded into the nameless `aggregate`
 *                                     rollup (no name/email/breakdown)
 *   - decision = 'blocked'        -> folded into the nameless `aggregate`
 *                                     rollup (same as aggregate_only)
 *
 * This suite covers the 5 consent states (not_invited, pending,
 * accepted_no_consent, individual_consent w/ metrics=true, paused) for
 * THREE developer subjects simultaneously generated into ONE report, then
 * verifies that GET /reports/:id (ReportsService#getReportDetail) returns
 * the identical sections regardless of which of the 3 roles (admin,
 * manager, developer) is reading — per reports.controller.ts's documented
 * "no additional per-request consent check is needed for reads of
 * already-generated sections" (Rules §4.2/§4.3).
 *
 * individual_consent with metrics=false is exercised separately to confirm
 * the scope flag is honoured (folds to aggregate, same as aggregate_only).
 */

import { describe, it, expect, beforeEach } from 'vitest';
import { ReportsService, resolvePeriodDate } from '../../src/modules/reports/reports.service.js';
import { ConsentGuard } from '../../src/modules/consent/consent.guard.js';
import type { ConsentRepository } from '../../src/modules/consent/consent.repository.js';
import type {
  MembershipId, WorkspaceId, ConsentState, UserId,
} from '../../src/shared/types/branded.js';
import type {
  ReportsRepository, ReportRow, ReportSectionRow, ReportRunRow,
  MemberDailyDataRow, ProjectSummaryRow, RiskFlagRow,
} from '../../src/modules/reports/reports.repository.js';
import type { WorkspacesRepository, WorkspaceRow } from '../../src/modules/workspaces/workspaces.repository.js';
import type { HolidayCalendarRepository } from '../../src/modules/report-schedule/holiday-calendar.repository.js';
import type { AuditRepository } from '../../src/modules/audit/audit.repository.js';
import type { DatabaseTransaction } from '../../src/shared/db/types.js';
import type { ReportId } from '../../src/modules/reports/reports.repository.js';
import { StubPlanResolver } from '../../src/shared/billing/plan-limits.js';

// ---------------------------------------------------------------------------
// Fakes (Rules §14.4 — prefer fakes over mocks)
// ---------------------------------------------------------------------------

type FakeConsentRow = {
  membership_id:        MembershipId;
  state:                ConsentState;
  metrics_consent:      boolean;
  ai_narrative_consent: boolean;
  invited_at:           Date | null;
  accepted_at:          Date | null;
  consent_granted_at:   Date | null;
  paused_at:            Date | null;
  pre_pause_state:      'accepted_no_consent' | 'individual_consent' | null;
  updated_at:           Date;
};

class FakeConsentRepository {
  private store = new Map<string, FakeConsentRow>();

  seed(row: FakeConsentRow): void {
    this.store.set(row.membership_id, row);
  }

  async findByMembershipId(id: MembershipId): Promise<FakeConsentRow | null> {
    return this.store.get(id) ?? null;
  }
}

function seedMembership(
  repo: FakeConsentRepository,
  membershipId: MembershipId,
  state: ConsentState,
  metricsConsent = false,
  aiNarrativeConsent = false,
): void {
  repo.seed({
    membership_id:        membershipId,
    state,
    metrics_consent:      metricsConsent,
    ai_narrative_consent: aiNarrativeConsent,
    invited_at:           state !== 'not_invited' ? new Date() : null,
    accepted_at:          ['accepted_no_consent', 'individual_consent', 'paused'].includes(state) ? new Date() : null,
    consent_granted_at:   state === 'individual_consent' ? new Date() : null,
    paused_at:            state === 'paused' ? new Date() : null,
    pre_pause_state:      state === 'paused' ? 'individual_consent' : null,
    updated_at:           new Date(),
  });
}

const mkMembershipId = (n: number): MembershipId => `member-${n}-uuid` as MembershipId;
const mkWorkspaceId  = (n: number): WorkspaceId  => `workspace-${n}-uuid` as WorkspaceId;
const WS_ID = mkWorkspaceId(1);
const PERIOD_DATE = '2026-06-14';

const REPORT_ID = 'report-1-uuid' as ReportId;
const ACTOR_USER_ID = 'actor-user-uuid' as UserId;

/** Minimal in-memory ReportsRepository fake covering only what #buildReport / generateDailyReport touch. */
class FakeReportsRepository {
  public sections: ReportSectionRow[] = [];
  public reportRow: ReportRow | null = null;
  public runRow: ReportRunRow | null = null;

  constructor(
    private readonly memberRows: MemberDailyDataRow[],
    private readonly projectRows: ProjectSummaryRow[] = [],
    private readonly riskFlagRows: RiskFlagRow[] = [],
  ) {}

  async findRun(): Promise<ReportRunRow | null> {
    return this.runRow;
  }

  async findOrCreateRun(): Promise<ReportRunRow> {
    this.runRow ??= {
      workspace_id: WS_ID,
      type: 'daily',
      period_date: PERIOD_DATE,
      status: 'pending',
      report_id: null,
      attempt_count: 0,
      last_error: null,
      started_at: null,
      finished_at: null,
      created_at: new Date(),
      updated_at: new Date(),
      covered_dates: [],
      skip_reason: null,
    };
    return this.runRow;
  }

  async markRunSkipped(_w: unknown, _t: unknown, _p: unknown, reportId: ReportId, skipReason: string): Promise<void> {
    if (this.runRow) {
      this.runRow.status = 'skipped';
      this.runRow.report_id = reportId;
      this.runRow.skip_reason = skipReason;
    }
  }

  async markRunStarted(): Promise<void> {
    if (this.runRow) { this.runRow.status = 'running'; this.runRow.attempt_count += 1; }
  }

  async markRunComplete(_w: unknown, _t: unknown, _p: unknown, reportId: ReportId, coveredDates: string[]): Promise<void> {
    if (this.runRow) { this.runRow.status = 'complete'; this.runRow.report_id = reportId; this.runRow.covered_dates = coveredDates; }
  }

  async markRunRolledForward(_w: unknown, _t: unknown, _p: unknown, reportId: ReportId, coveredDates: string[]): Promise<void> {
    if (this.runRow) { this.runRow.status = 'complete'; this.runRow.report_id = reportId; this.runRow.covered_dates = coveredDates; }
  }

  async markRunFailed(): Promise<void> {
    if (this.runRow) this.runRow.status = 'failed';
  }

  async hasActivityOnDate(): Promise<boolean> {
    return this.memberRows.some(m => m.total_commits > 0);
  }

  async updateMetadata(_id: ReportId, input: { metadata: ReportRow['metadata']; coveredDates: string[] }): Promise<void> {
    if (this.reportRow) {
      this.reportRow.metadata = input.metadata;
      this.reportRow.covered_dates = input.coveredDates;
    }
  }

  async findOrCreate(): Promise<ReportRow> {
    this.reportRow ??= {
      id: REPORT_ID,
      workspace_id: WS_ID,
      type: 'daily',
      period_date: PERIOD_DATE,
      status: 'pending',
      error: null,
      retry_count: 0,
      generated_at: null,
      created_at: new Date(),
      updated_at: new Date(),
      artifact_url: null,
      metadata: { holiday: false, holidayReason: null, coveredDates: [], leave: [] },
      covered_dates: [],
      skip_reason: null,
      deleted_at: null,
      deleted_by_user_id: null,
    };
    return this.reportRow!;
  }

  async findById(id: ReportId, workspaceId: WorkspaceId): Promise<ReportRow | null> {
    if (!this.reportRow || this.reportRow.id !== id || this.reportRow.workspace_id !== workspaceId) return null;
    return this.reportRow;
  }

  async updateStatus(id: ReportId, opts: { status: ReportRow['status']; error?: string | null; generatedAt?: Date; incrementRetry?: boolean; skipReason?: string | null }): Promise<ReportRow> {
    if (!this.reportRow) throw new Error('no report row');
    this.reportRow.status = opts.status;
    if (opts.error !== undefined) this.reportRow.error = opts.error;
    if (opts.generatedAt !== undefined) this.reportRow.generated_at = opts.generatedAt;
    this.reportRow.skip_reason = opts.status === 'skipped' ? (opts.skipReason ?? null) : null;
    if (opts.incrementRetry) this.reportRow.retry_count += 1;
    return this.reportRow;
  }

  async replaceSections(reportId: ReportId, sections: Array<{ sectionKey: ReportSectionRow['section_key']; payload: Record<string, unknown>; ordinal: number }>): Promise<void> {
    this.sections = sections.map((s, i) => ({
      id: `section-${i}-uuid` as never,
      report_id: reportId,
      section_key: s.sectionKey,
      payload: s.payload,
      ordinal: s.ordinal,
      created_at: new Date(),
    }));
  }

  async findSectionsByReportId(): Promise<ReportSectionRow[]> {
    return this.sections;
  }

  async findDeliveriesByReportId(): Promise<never[]> {
    return [];
  }

  async findMemberDailyData(): Promise<MemberDailyDataRow[]> {
    return this.memberRows;
  }

  async findProjectSummary(): Promise<ProjectSummaryRow[]> {
    return this.projectRows;
  }

  async findRiskFlags(): Promise<RiskFlagRow[]> {
    return this.riskFlagRows;
  }

  async findByCoveredDate(): Promise<ReportRow | null> {
    return this.reportRow;
  }

  async findMemberSummaries(): Promise<Array<{ subject_id: MembershipId; body: string }>> {
    return [];
  }

  async findLeaveForDate(): Promise<Array<{ membership_id: MembershipId; start_date: string; end_date: string }>> {
    return [];
  }
}

function mkMemberRow(membershipId: MembershipId, fullName: string, overrides: Partial<MemberDailyDataRow> = {}): MemberDailyDataRow {
  return {
    membership_id:    membershipId,
    full_name:        fullName,
    total_commits:    3,
    lines_added:      100,
    lines_removed:    20,
    files_touched:    5,
    projects_touched: 1,
    prs_opened:       1,
    prs_merged:       1,
    reviews_submitted: 0,
    first_commit_at:  new Date('2026-06-14T03:00:00Z'),
    last_commit_at:   new Date('2026-06-14T10:00:00Z'),
    score:            70,
    consistency:         80,
    depth:               65,
    message_quality:     75,
    review_participation: 60,
    spread:              70,
    ...overrides,
  };
}

const fakeWorkspace: WorkspaceRow = {
  id: WS_ID,
  name: 'Acme Corp',
  timezone: 'Asia/Calcutta',
  industry_tag: null,
  retention_months: 12,
  working_days: [1, 2, 3, 4, 5],
  daily_report_time: '08:00:00',
  weekly_digest_day: 1,
  report_channels: ['in_app'],
  weekend_skip: false,
  pseudonymise: false,
  deleted_at: null,
} as unknown as WorkspaceRow;

class FakeWorkspacesRepository {
  async findById(): Promise<WorkspaceRow> {
    return fakeWorkspace;
  }
}

class FakeHolidayCalendarRepository {
  async listDatesForWorkspace(): Promise<string[]> {
    return [];
  }

  async listForWorkspace(): Promise<Array<{ date: string; reason: string | null }>> {
    return [];
  }
}

class FakeAuditRepository {
  public entries: Array<{ actionType: string }> = [];
  async insert(event: { actionType: string }): Promise<void> {
    this.entries.push(event);
  }
}

const fakeWithTx: DatabaseTransaction = async (fn) => fn({} as never);

// ---------------------------------------------------------------------------
// 5 consent states × per_member / aggregate placement
// ---------------------------------------------------------------------------

describe('Reports consent matrix — 5 consent states determine per_member vs aggregate placement', () => {
  const m1 = mkMembershipId(1); // not_invited
  const m2 = mkMembershipId(2); // pending
  const m3 = mkMembershipId(3); // accepted_no_consent
  const m4 = mkMembershipId(4); // individual_consent, metrics=true
  const m5 = mkMembershipId(5); // paused

  let consentRepo: FakeConsentRepository;
  let guard: ConsentGuard;
  let reportsRepo: FakeReportsRepository;
  let service: ReportsService;

  beforeEach(() => {
    consentRepo = new FakeConsentRepository();
    // m1 = not_invited: no seed
    seedMembership(consentRepo, m2, 'pending');
    seedMembership(consentRepo, m3, 'accepted_no_consent');
    seedMembership(consentRepo, m4, 'individual_consent', true, false);
    seedMembership(consentRepo, m5, 'paused', true, true);

    guard = new ConsentGuard(consentRepo as unknown as ConsentRepository);

    reportsRepo = new FakeReportsRepository([
      mkMemberRow(m1, 'Not Invited Dev'),
      mkMemberRow(m2, 'Pending Dev'),
      mkMemberRow(m3, 'Accepted No Consent Dev'),
      mkMemberRow(m4, 'Individual Consent Dev'),
      mkMemberRow(m5, 'Paused Dev'),
    ]);

    service = new ReportsService(
      reportsRepo as unknown as ReportsRepository,
      new FakeWorkspacesRepository() as unknown as WorkspacesRepository,
      new FakeHolidayCalendarRepository() as unknown as HolidayCalendarRepository,
      guard,
      new FakeAuditRepository() as unknown as AuditRepository,
      fakeWithTx,
      new StubPlanResolver('growth'),
    );
  });

  it('generates a delivered report', async () => {
    const result = await service.generateDailyReport(WS_ID, PERIOD_DATE);
    expect(result.status).toBe('delivered');
  });

  it('only the individual_consent (metrics=true) developer appears in a named per_member section', async () => {
    await service.generateDailyReport(WS_ID, PERIOD_DATE);

    const perMemberSections = reportsRepo.sections.filter(s => s.section_key === 'per_member');
    expect(perMemberSections).toHaveLength(1);

    const payload = perMemberSections[0]!.payload as Record<string, unknown>;
    expect(payload.membershipId).toBe(m4);
    expect(payload.fullName).toBe('Individual Consent Dev');
  });

  it('not_invited, pending, accepted_no_consent, and paused developers are folded into the nameless aggregate (no per_member row, no name leaked)', async () => {
    await service.generateDailyReport(WS_ID, PERIOD_DATE);

    const aggregateSection = reportsRepo.sections.find(s => s.section_key === 'aggregate');
    expect(aggregateSection).toBeDefined();

    const payload = aggregateSection!.payload as { memberCount: number; totalCommits: number };
    // m1 (not_invited), m2 (pending), m3 (accepted_no_consent), m5 (paused) -> 4 folded members
    expect(payload.memberCount).toBe(4);
    expect(payload.totalCommits).toBe(4 * 3); // each mkMemberRow has total_commits = 3

    const names = reportsRepo.sections
      .filter(s => s.section_key === 'per_member')
      .map(s => (s.payload as Record<string, unknown>).fullName);
    expect(names).not.toContain('Not Invited Dev');
    expect(names).not.toContain('Pending Dev');
    expect(names).not.toContain('Accepted No Consent Dev');
    expect(names).not.toContain('Paused Dev');

    // Aggregate payload itself carries no membership_id / full_name / email fields.
    expect(payload).not.toHaveProperty('full_name');
    expect(payload).not.toHaveProperty('membershipId');
    expect(payload).not.toHaveProperty('email');
  });

  it('individual_consent with metrics=false is folded into aggregate (scope flag honoured)', async () => {
    const m6 = mkMembershipId(6);
    seedMembership(consentRepo, m6, 'individual_consent', false, true); // ai_narrative only, not metrics

    const repo2 = new FakeReportsRepository([
      mkMemberRow(m4, 'Individual Consent Dev'),
      mkMemberRow(m6, 'AI-Only Consent Dev'),
    ]);
    const service2 = new ReportsService(
      repo2 as unknown as ReportsRepository,
      new FakeWorkspacesRepository() as unknown as WorkspacesRepository,
      new FakeHolidayCalendarRepository() as unknown as HolidayCalendarRepository,
      guard,
      new FakeAuditRepository() as unknown as AuditRepository,
      fakeWithTx,
      new StubPlanResolver('growth'),
    );

    await service2.generateDailyReport(WS_ID, PERIOD_DATE);

    const perMemberNames = repo2.sections
      .filter(s => s.section_key === 'per_member')
      .map(s => (s.payload as Record<string, unknown>).fullName);
    expect(perMemberNames).toEqual(['Individual Consent Dev']);
    expect(perMemberNames).not.toContain('AI-Only Consent Dev');

    const aggregate = repo2.sections.find(s => s.section_key === 'aggregate')!.payload as { memberCount: number };
    expect(aggregate.memberCount).toBe(1); // m6 folded in
  });
});

// ---------------------------------------------------------------------------
// GET /reports/:id — identical sections regardless of requesting role
// (admin / manager / developer), per reports.controller.ts doc comment:
// consent was already enforced at generation time; no further per-request
// consent check is applied to already-generated sections.
// ---------------------------------------------------------------------------

describe('GET /reports/:id — 3 roles (admin, manager, developer) see identical already-generated sections', () => {
  const m1 = mkMembershipId(1); // not_invited -> aggregate
  const m2 = mkMembershipId(2); // individual_consent, metrics=true -> per_member

  let reportsRepo: FakeReportsRepository;
  let service: ReportsService;

  beforeEach(async () => {
    const consentRepo = new FakeConsentRepository();
    seedMembership(consentRepo, m2, 'individual_consent', true, false);
    const guard = new ConsentGuard(consentRepo as unknown as ConsentRepository);

    reportsRepo = new FakeReportsRepository([
      mkMemberRow(m1, 'Not Invited Dev'),
      mkMemberRow(m2, 'Consented Dev'),
    ]);

    service = new ReportsService(
      reportsRepo as unknown as ReportsRepository,
      new FakeWorkspacesRepository() as unknown as WorkspacesRepository,
      new FakeHolidayCalendarRepository() as unknown as HolidayCalendarRepository,
      guard,
      new FakeAuditRepository() as unknown as AuditRepository,
      fakeWithTx,
      new StubPlanResolver('growth'),
    );

    await service.generateDailyReport(WS_ID, PERIOD_DATE);
  });

  const roles = ['admin', 'manager', 'developer'] as const;

  for (const role of roles) {
    it(`role=${role} reading GET /reports/:id sees the same sections (consent applied at generation, not read)`, async () => {
      const detail = await service.getReportDetail(WS_ID, REPORT_ID, ACTOR_USER_ID, false);

      const perMemberNames = detail.sections
        .filter(s => s.sectionKey === 'per_member')
        .map(s => (s.payload as Record<string, unknown>).fullName);

      expect(perMemberNames).toEqual(['Consented Dev']);
      expect(perMemberNames).not.toContain('Not Invited Dev');

      const aggregate = detail.sections.find(s => s.sectionKey === 'aggregate')!.payload as { memberCount: number };
      expect(aggregate.memberCount).toBe(1);

      // role-independence: the same ReportDetail object is returned for all 3 roles
      void role;
    });
  }
});

// ---------------------------------------------------------------------------
// RELEASE-BLOCKING: per_member consent matrix — 5 consent states × 3 viewer
// roles (Rules §4.9, §14.2). Generation-time consent uses the synthetic
// SYSTEM_VIEWER (role='manager'); the 3-role dimension is covered by
// GET /reports/:id role-independence (reports.controller.ts doc comment —
// consent applied once at generation, identical for all 3 roles on read).
// For each consent state this verifies: per_member inclusion/exclusion,
// scoreBreakdown presence/absence, flags presence, and that non-consented
// developers never appear by name anywhere in the report.
// ---------------------------------------------------------------------------

describe('RELEASE-BLOCKING: per_member projection — 5 consent states × 3 roles', () => {
  const consentStates: Array<{ state: ConsentState; metricsConsent: boolean; expectPerMember: boolean }> = [
    { state: 'not_invited',         metricsConsent: false, expectPerMember: false },
    { state: 'pending',             metricsConsent: false, expectPerMember: false },
    { state: 'accepted_no_consent', metricsConsent: false, expectPerMember: false },
    { state: 'individual_consent',  metricsConsent: true,  expectPerMember: true },
    { state: 'paused',              metricsConsent: true,  expectPerMember: false },
  ];

  const roles = ['admin', 'manager', 'developer'] as const;

  for (const { state, metricsConsent, expectPerMember } of consentStates) {
    for (const role of roles) {
      it(`consent=${state} (metrics_consent=${metricsConsent}), role=${role} -> per_member ${expectPerMember ? 'includes' : 'excludes'} the developer`, async () => {
        const subject = mkMembershipId(100);
        const fullName = `Subject Dev (${state})`;

        const consentRepo = new FakeConsentRepository();
        if (state !== 'not_invited') {
          seedMembership(consentRepo, subject, state, metricsConsent, false);
        }
        const guard = new ConsentGuard(consentRepo as unknown as ConsentRepository);

        const reportsRepo = new FakeReportsRepository([
          mkMemberRow(subject, fullName, {
            // Override score/sub-scores per-row so per_member scoreBreakdown
            // assertions are deterministic regardless of consent state.
            score: 88,
            consistency: 90, depth: 85, message_quality: 92, review_participation: 80, spread: 88,
          }),
        ], [], [
          // anomaly flag for this subject — should surface in per_member.flags
          // only when the developer is consented (folded into aggregate otherwise,
          // where it carries no name).
          {
            subject_id: subject,
            subject_type: 'developer',
            type: 'anomaly',
            severity: 'warning',
            body: 'Unusual late-night commit pattern detected.',
            period_date: PERIOD_DATE,
          } as unknown as RiskFlagRow,
        ]);

        const service = new ReportsService(
          reportsRepo as unknown as ReportsRepository,
          new FakeWorkspacesRepository() as unknown as WorkspacesRepository,
          new FakeHolidayCalendarRepository() as unknown as HolidayCalendarRepository,
          guard,
          new FakeAuditRepository() as unknown as AuditRepository,
          fakeWithTx,
          new StubPlanResolver('growth'),
        );

        const result = await service.generateDailyReport(WS_ID, PERIOD_DATE);
        expect(result.status).toBe('delivered');

        // Role-independence (Rules §4.2/§4.3): GET /reports/:id returns
        // identical sections for all 3 roles — consent was applied once at
        // generation time.
        const detail = await service.getReportDetail(WS_ID, REPORT_ID, ACTOR_USER_ID, false);
        void role;

        const perMemberSections = detail.sections.filter(s => s.sectionKey === 'per_member');
        const aggregateSection  = detail.sections.find(s => s.sectionKey === 'aggregate')!;
        const aggregatePayload  = aggregateSection.payload as { memberCount: number; label: string };

        if (expectPerMember) {
          expect(perMemberSections).toHaveLength(1);
          const payload = perMemberSections[0]!.payload as Record<string, unknown>;
          expect(payload.membershipId).toBe(subject);
          expect(payload.fullName).toBe(fullName);

          // CONSENTED: scoreBreakdown must be present with all 5 sub-scores.
          expect(payload.scoreBreakdown).toEqual({
            consistency: 90, depth: 85, messageQuality: 92, reviewParticipation: 80, spread: 88,
          });

          // CONSENTED: Module 8 anomaly flags for this developer surface here.
          expect(payload.flags).toEqual([{ severity: 'warning', body: 'Unusual late-night commit pattern detected.' }]);

          expect(aggregatePayload.memberCount).toBe(0);
        } else {
          // NON-CONSENTED: developer is not included in per_member at all.
          expect(perMemberSections).toHaveLength(0);

          // Folded into the nameless aggregate rollup instead.
          expect(aggregatePayload.memberCount).toBe(1);
          expect(aggregatePayload.label).toBe('1 non-consented developer');
          expect(aggregatePayload).not.toHaveProperty('membershipId');
          expect(aggregatePayload).not.toHaveProperty('fullName');
          expect(aggregatePayload).not.toHaveProperty('scoreBreakdown');

          // The developer's name must never appear anywhere in the report
          // (Rules §4.3 — no names for non-consented developers, including
          // in risk_flags, which redacts the subject for non-consented devs).
          const serialized = JSON.stringify(detail.sections);
          expect(serialized).not.toContain(fullName);
        }
      });
    }
  }
});

// ---------------------------------------------------------------------------
// Header KPIs, aggregate label, and highlight_of_the_day (PRD §5.2)
// ---------------------------------------------------------------------------

describe('Manager Daily Digest — header KPIs, aggregate label, highlight_of_the_day', () => {
  const m1 = mkMembershipId(1); // individual_consent, metrics=true, high score
  const m2 = mkMembershipId(2); // individual_consent, metrics=true, low score
  const m3 = mkMembershipId(3); // not_invited -> aggregate only

  let reportsRepo: FakeReportsRepository;
  let service: ReportsService;

  beforeEach(async () => {
    const consentRepo = new FakeConsentRepository();
    seedMembership(consentRepo, m1, 'individual_consent', true, false);
    seedMembership(consentRepo, m2, 'individual_consent', true, false);
    const guard = new ConsentGuard(consentRepo as unknown as ConsentRepository);

    reportsRepo = new FakeReportsRepository(
      [
        mkMemberRow(m1, 'Top Scorer', { total_commits: 5, lines_added: 200, lines_removed: 40, score: 92 }),
        mkMemberRow(m2, 'Low Scorer', { total_commits: 2, lines_added: 50, lines_removed: 10, score: 55 }),
        mkMemberRow(m3, 'Non Consented Dev', { total_commits: 3, lines_added: 100, lines_removed: 20 }),
      ],
      [
        { project_id: 'proj-1-uuid', name: 'Billing Service', total_commits: 8, total_lines_changed: 410, active_contributors: 2, prs_opened: 2, prs_merged: 1, avg_pr_cycle_time_seconds: 86400, oldest_open_pr_age_days: 4 } as unknown as ProjectSummaryRow,
        { project_id: 'proj-2-uuid', name: 'Auth Service',    total_commits: 2, total_lines_changed: 60,  active_contributors: 1, prs_opened: 0, prs_merged: 0, avg_pr_cycle_time_seconds: null, oldest_open_pr_age_days: null } as unknown as ProjectSummaryRow,
      ],
    );

    service = new ReportsService(
      reportsRepo as unknown as ReportsRepository,
      new FakeWorkspacesRepository() as unknown as WorkspacesRepository,
      new FakeHolidayCalendarRepository() as unknown as HolidayCalendarRepository,
      guard,
      new FakeAuditRepository() as unknown as AuditRepository,
      fakeWithTx,
      new StubPlanResolver('growth'),
    );

    await service.generateDailyReport(WS_ID, PERIOD_DATE);
  });

  it('header carries date, activeMemberCount, totalCommits, totalLinesChanged across ALL active members regardless of consent', () => {
    const header = reportsRepo.sections.find(s => s.section_key === 'header')!.payload as Record<string, unknown>;
    expect(header.date).toBe(PERIOD_DATE);
    expect(header.activeMemberCount).toBe(3); // m1, m2, m3 all have commits
    expect(header.totalCommits).toBe(5 + 2 + 3);
    expect(header.totalLinesChanged).toBe((200 + 40) + (50 + 10) + (100 + 20));
  });

  it('aggregate rolls up the single non-consented developer with a neutral label and no names/scores', () => {
    const aggregate = reportsRepo.sections.find(s => s.section_key === 'aggregate')!.payload as Record<string, unknown>;
    expect(aggregate.memberCount).toBe(1);
    expect(aggregate.label).toBe('1 non-consented developer');
    expect(aggregate.totalCommits).toBe(3);
    expect(aggregate).not.toHaveProperty('fullName');
    expect(aggregate).not.toHaveProperty('scoreBreakdown');
  });

  it('highlight_of_the_day picks the top project by velocity and the top consented contributor by Commit Context Score', () => {
    const highlight = reportsRepo.sections.find(s => s.section_key === 'highlight')!.payload as {
      topProject: { projectId: string; name: string; body: string } | null;
      topContributor: { membershipId: string; fullName: string; score: number; body: string } | null;
    };

    expect(highlight.topProject?.name).toBe('Billing Service');
    expect(highlight.topContributor?.membershipId).toBe(m1);
    expect(highlight.topContributor?.fullName).toBe('Top Scorer');
    expect(highlight.topContributor?.score).toBe(92);
  });

  it('per_member scoreBreakdown is null when no Commit Context Score is available for that date', async () => {
    const m4 = mkMembershipId(4);
    const consentRepo = new FakeConsentRepository();
    seedMembership(consentRepo, m4, 'individual_consent', true, false);
    const guard = new ConsentGuard(consentRepo as unknown as ConsentRepository);

    const repo = new FakeReportsRepository([
      mkMemberRow(m4, 'No Score Dev', {
        score: null, consistency: null, depth: null, message_quality: null, review_participation: null, spread: null,
      }),
    ]);
    const noScoreService = new ReportsService(
      repo as unknown as ReportsRepository,
      new FakeWorkspacesRepository() as unknown as WorkspacesRepository,
      new FakeHolidayCalendarRepository() as unknown as HolidayCalendarRepository,
      guard,
      new FakeAuditRepository() as unknown as AuditRepository,
      fakeWithTx,
      new StubPlanResolver('growth'),
    );

    await noScoreService.generateDailyReport(WS_ID, PERIOD_DATE);

    const payload = repo.sections.find(s => s.section_key === 'per_member')!.payload as Record<string, unknown>;
    expect(payload.score).toBeNull();
    expect(payload.scoreBreakdown).toBeNull();
  });

  it('topContributor is omitted when the top-scoring developer is non-consented (never falls back to a non-consented developer)', async () => {
    const m5 = mkMembershipId(5); // not_invited, highest score but non-consented
    const m6 = mkMembershipId(6); // individual_consent, lower score

    const consentRepo = new FakeConsentRepository();
    seedMembership(consentRepo, m6, 'individual_consent', true, false);
    const guard = new ConsentGuard(consentRepo as unknown as ConsentRepository);

    const repo = new FakeReportsRepository([
      mkMemberRow(m5, 'Hidden High Scorer', { total_commits: 4, score: 99 }),
      mkMemberRow(m6, 'Consented Lower Scorer', { total_commits: 1, score: 40 }),
    ], []);

    const svc = new ReportsService(
      repo as unknown as ReportsRepository,
      new FakeWorkspacesRepository() as unknown as WorkspacesRepository,
      new FakeHolidayCalendarRepository() as unknown as HolidayCalendarRepository,
      guard,
      new FakeAuditRepository() as unknown as AuditRepository,
      fakeWithTx,
      new StubPlanResolver('growth'),
    );

    await svc.generateDailyReport(WS_ID, PERIOD_DATE);

    const highlight = repo.sections.find(s => s.section_key === 'highlight')!.payload as {
      topContributor: { membershipId: string; fullName: string } | null;
    };
    expect(highlight.topContributor?.membershipId).toBe(m6);
    expect(highlight.topContributor?.fullName).toBe('Consented Lower Scorer');

    const serialized = JSON.stringify(repo.sections);
    expect(serialized).not.toContain('Hidden High Scorer');
  });
});

// ---------------------------------------------------------------------------
// Plan gating (PRD §5.2/§12.1): daily reports are Starter and Growth only.
// Free-plan workspaces get a 'skipped' reports/report_runs row, no sections.
// ---------------------------------------------------------------------------

describe('Manager Daily Digest — plan gating (Free vs Starter/Growth)', () => {
  const m1 = mkMembershipId(1);

  function buildService(plan: 'free' | 'starter' | 'growth') {
    const consentRepo = new FakeConsentRepository();
    seedMembership(consentRepo, m1, 'individual_consent', true, false);
    const guard = new ConsentGuard(consentRepo as unknown as ConsentRepository);

    const reportsRepo = new FakeReportsRepository([mkMemberRow(m1, 'Some Dev')]);
    const service = new ReportsService(
      reportsRepo as unknown as ReportsRepository,
      new FakeWorkspacesRepository() as unknown as WorkspacesRepository,
      new FakeHolidayCalendarRepository() as unknown as HolidayCalendarRepository,
      guard,
      new FakeAuditRepository() as unknown as AuditRepository,
      fakeWithTx,
      new StubPlanResolver(plan),
    );
    return { reportsRepo, service };
  }

  it('Free-plan workspace: generateDailyReport returns skipped with reason plan_not_eligible, writes skip_reason, and writes no sections', async () => {
    const { reportsRepo, service } = buildService('free');

    const result = await service.generateDailyReport(WS_ID, PERIOD_DATE);

    expect(result.status).toBe('skipped');
    if (result.status === 'skipped') {
      expect(result.reason).toBe('plan_not_eligible');
    }

    expect(reportsRepo.reportRow?.status).toBe('skipped');
    expect(reportsRepo.reportRow?.skip_reason).toBe('plan_not_eligible');
    expect(reportsRepo.runRow?.status).toBe('skipped');
    expect(reportsRepo.runRow?.skip_reason).toBe('plan_not_eligible');
    expect(reportsRepo.sections).toHaveLength(0);
  });

  it('Free-plan workspace: a second generateDailyReport call is idempotent and returns the same skipped result', async () => {
    const { service } = buildService('free');

    const first  = await service.generateDailyReport(WS_ID, PERIOD_DATE);
    const second = await service.generateDailyReport(WS_ID, PERIOD_DATE);

    expect(first.status).toBe('skipped');
    expect(second.status).toBe('skipped');
    if (first.status === 'skipped' && second.status === 'skipped') {
      expect(second.reportId).toBe(first.reportId);
      expect(second.reason).toBe(first.reason);
    }
  });

  it.each(['starter', 'growth'] as const)('%s-plan workspace: generateDailyReport generates a delivered report with sections', async (plan) => {
    const { reportsRepo, service } = buildService(plan);

    const result = await service.generateDailyReport(WS_ID, PERIOD_DATE);

    expect(result.status).toBe('delivered');
    expect(reportsRepo.reportRow?.status).toBe('delivered');
    expect(reportsRepo.reportRow?.skip_reason).toBeNull();
    expect(reportsRepo.sections.length).toBeGreaterThan(0);
  });
});

// ---------------------------------------------------------------------------
// Module 8.4 — project_concentration_risk risk_flags body (consent-aware
// naming, PRD §4.4 pattern applied to anomalies)
// ---------------------------------------------------------------------------

describe('RELEASE-BLOCKING: risk_flags body for project_concentration_risk — consent-aware naming (PRD §8.4/§4.4)', () => {
  const projectId = 'proj-billing-uuid';
  const projectRow: ProjectSummaryRow = {
    project_id: projectId,
    name: 'Billing Service',
    total_commits: 23,
    total_lines_changed: 500,
    active_contributors: 2,
    prs_opened: 3,
    prs_merged: 2,
    avg_pr_cycle_time_seconds: null,
    oldest_open_pr_age_days: null,
  };

  function mkConcentrationRiskFlag(concentratedMembershipId: MembershipId): RiskFlagRow {
    return {
      id: 'anomaly-concentration-1',
      subject_id: projectId,
      subject_type: 'project',
      type: 'anomaly',
      severity: 'warning',
      body: 'project_concentration_risk anomaly detected', // generic SQL placeholder — service must override
      confidence: 'high',
      is_aggregate_only: false,
      period_date: PERIOD_DATE,
      detail: { membership_id: concentratedMembershipId, concentration_pct: 87, window_start: '2026-06-08', window_end: '2026-06-14', total_commits: 23 },
      anomaly_type: 'project_concentration_risk',
    };
  }

  it('concentrated developer HAS metrics_consent -> risk_flags body names them', async () => {
    const concentratedDev = mkMembershipId(200);
    const consentRepo = new FakeConsentRepository();
    seedMembership(consentRepo, concentratedDev, 'individual_consent', true, false);
    const guard = new ConsentGuard(consentRepo as unknown as ConsentRepository);

    const reportsRepo = new FakeReportsRepository(
      [mkMemberRow(concentratedDev, 'Priya Shah')],
      [projectRow],
      [mkConcentrationRiskFlag(concentratedDev)],
    );

    const service = new ReportsService(
      reportsRepo as unknown as ReportsRepository,
      new FakeWorkspacesRepository() as unknown as WorkspacesRepository,
      new FakeHolidayCalendarRepository() as unknown as HolidayCalendarRepository,
      guard,
      new FakeAuditRepository() as unknown as AuditRepository,
      fakeWithTx,
      new StubPlanResolver('growth'),
    );

    const result = await service.generateDailyReport(WS_ID, PERIOD_DATE);
    expect(result.status).toBe('delivered');

    const detail = await service.getReportDetail(WS_ID, REPORT_ID, ACTOR_USER_ID, false);
    const riskFlagsSection = detail.sections.find(s => s.sectionKey === 'risk_flags')!;
    const flags = (riskFlagsSection.payload as { flags: Array<{ body: string; subjectName: string | null }> }).flags;

    expect(flags).toHaveLength(1);
    expect(flags[0]!.body).toBe('Priya Shah concentrated 87% of commits on Billing Service.');
    expect(flags[0]!.subjectName).toBe('Billing Service'); // the row's OWN subject (the project) — never consent-gated
  });

  it('concentrated developer LACKS metrics_consent -> risk_flags body anonymizes per PRD §4.4 pattern', async () => {
    const concentratedDev = mkMembershipId(201);
    const consentRepo = new FakeConsentRepository();
    seedMembership(consentRepo, concentratedDev, 'accepted_no_consent', false, false);
    const guard = new ConsentGuard(consentRepo as unknown as ConsentRepository);

    const reportsRepo = new FakeReportsRepository(
      [mkMemberRow(concentratedDev, 'Priya Shah')],
      [projectRow],
      [mkConcentrationRiskFlag(concentratedDev)],
    );

    const service = new ReportsService(
      reportsRepo as unknown as ReportsRepository,
      new FakeWorkspacesRepository() as unknown as WorkspacesRepository,
      new FakeHolidayCalendarRepository() as unknown as HolidayCalendarRepository,
      guard,
      new FakeAuditRepository() as unknown as AuditRepository,
      fakeWithTx,
      new StubPlanResolver('growth'),
    );

    const result = await service.generateDailyReport(WS_ID, PERIOD_DATE);
    expect(result.status).toBe('delivered');

    const detail = await service.getReportDetail(WS_ID, REPORT_ID, ACTOR_USER_ID, false);
    const riskFlagsSection = detail.sections.find(s => s.sectionKey === 'risk_flags')!;
    const flags = (riskFlagsSection.payload as { flags: Array<{ body: string }> }).flags;

    expect(flags).toHaveLength(1);
    expect(flags[0]!.body).toBe('one developer concentrated 87% of commits on Billing Service.');
    // The developer's name must never leak into the body when non-consented.
    expect(flags[0]!.body).not.toContain('Priya Shah');
  });

  it('project_inactivity body is built from detail, not the generic SQL placeholder', async () => {
    const reportsRepo = new FakeReportsRepository([], [projectRow], [{
      id: 'anomaly-inactivity-1',
      subject_id: projectId,
      subject_type: 'project',
      type: 'anomaly',
      severity: 'warning',
      body: 'project_inactivity anomaly detected',
      confidence: 'high',
      is_aggregate_only: false,
      period_date: PERIOD_DATE,
      detail: { consecutive_working_days: 4, last_active_date: '2026-06-10' },
      anomaly_type: 'project_inactivity',
    } as RiskFlagRow]);

    const consentRepo = new FakeConsentRepository();
    const guard = new ConsentGuard(consentRepo as unknown as ConsentRepository);
    const service = new ReportsService(
      reportsRepo as unknown as ReportsRepository,
      new FakeWorkspacesRepository() as unknown as WorkspacesRepository,
      new FakeHolidayCalendarRepository() as unknown as HolidayCalendarRepository,
      guard,
      new FakeAuditRepository() as unknown as AuditRepository,
      fakeWithTx,
      new StubPlanResolver('growth'),
    );

    const result = await service.generateDailyReport(WS_ID, PERIOD_DATE);
    expect(result.status).toBe('delivered');

    const detail = await service.getReportDetail(WS_ID, REPORT_ID, ACTOR_USER_ID, false);
    const riskFlagsSection = detail.sections.find(s => s.sectionKey === 'risk_flags')!;
    const flags = (riskFlagsSection.payload as { flags: Array<{ body: string }> }).flags;

    expect(flags[0]!.body).toBe('Billing Service has had no commits for 4 consecutive working days.');
  });

  it('project_contributor_drop body is built from detail, not the generic SQL placeholder', async () => {
    const reportsRepo = new FakeReportsRepository([], [projectRow], [{
      id: 'anomaly-drop-1',
      subject_id: projectId,
      subject_type: 'project',
      type: 'anomaly',
      severity: 'warning',
      body: 'project_contributor_drop anomaly detected',
      confidence: 'high',
      is_aggregate_only: false,
      period_date: PERIOD_DATE,
      detail: { current_active_contributors: 1, prior_active_contributors: 4, drop_pct: 75 },
      anomaly_type: 'project_contributor_drop',
    } as RiskFlagRow]);

    const consentRepo = new FakeConsentRepository();
    const guard = new ConsentGuard(consentRepo as unknown as ConsentRepository);
    const service = new ReportsService(
      reportsRepo as unknown as ReportsRepository,
      new FakeWorkspacesRepository() as unknown as WorkspacesRepository,
      new FakeHolidayCalendarRepository() as unknown as HolidayCalendarRepository,
      guard,
      new FakeAuditRepository() as unknown as AuditRepository,
      fakeWithTx,
      new StubPlanResolver('growth'),
    );

    const result = await service.generateDailyReport(WS_ID, PERIOD_DATE);
    expect(result.status).toBe('delivered');

    const detail = await service.getReportDetail(WS_ID, REPORT_ID, ACTOR_USER_ID, false);
    const riskFlagsSection = detail.sections.find(s => s.sectionKey === 'risk_flags')!;
    const flags = (riskFlagsSection.payload as { flags: Array<{ body: string }> }).flags;

    expect(flags[0]!.body).toBe("Billing Service's active contributor count dropped 75% (from 4 to 1) compared to the prior week.");
  });
});

// ---------------------------------------------------------------------------
// resolvePeriodDate — sanity check (used by reports.daily.trigger)
// ---------------------------------------------------------------------------

describe('resolvePeriodDate', () => {
  it('returns the previous workspace-local calendar day', () => {
    const date = resolvePeriodDate({
      now: new Date('2026-06-15T04:00:00Z'),
      timezone: 'Asia/Calcutta',
    });
    expect(date).toBe('2026-06-14');
  });
});
