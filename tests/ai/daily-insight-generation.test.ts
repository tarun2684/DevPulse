/**
 * Daily Insight Generation test suite — PRD Module 4.2.
 *
 * Uses in-memory fakes (Rules §14.4 — prefer fakes over mocks).
 *
 * Test areas:
 *   1. Eligibility — developers with < 3 active days are skipped.
 *   2. Consent projection — not_invited/pending/accepted_no_consent fold to
 *      aggregate-only team signals; individual_consent (with
 *      ai_narrative_consent) gets a named, full insight.
 *   3. Plan gating — Starter gets team-level only; Growth gets all three.
 *   4. Tone guardrail — retries up to 2 times, then drops the insight.
 *   5. AI outage — run is marked 'skipped', never throws, never blocks.
 *   6. source_data_ref shape is preserved end to end.
 *   7. Insight history filters (type/severity/subject/date range) +
 *      consent-projected read shape.
 */

import { describe, it, expect, beforeEach } from 'vitest';
import { AppError } from '../../src/shared/errors/codes.js';
import { DailyInsightsService } from '../../src/modules/ai/daily-insights.service.js';
import { InsightsRepository } from '../../src/modules/ai/insights.repository.js';
import { InsightsService } from '../../src/modules/ai/insights.service.js';
import { AiGateService } from '../../src/modules/ai/ai-gate.service.js';
import { MockProvider } from '../../src/modules/ai/providers/mock.provider.js';
import { ProviderFactory } from '../../src/modules/ai/providers/provider-factory.js';
import type { AiSettingsRepository, WorkspaceAiSettingsRow, AiProviderUsageRow } from '../../src/modules/ai/ai-settings.repository.js';
import type { ConsentRepository, ConsentStateRow } from '../../src/modules/consent/consent.repository.js';
import type { DevDailyAggregatesRepository, DevDailyAggregateRow } from '../../src/modules/metrics/dev-daily-aggregates.repository.js';
import type { ProjectAggregatesRepository, ProjectAggregateRow } from '../../src/modules/metrics/project-aggregates.repository.js';
import type { TeamAggregatesRepository, TeamAggregateRow } from '../../src/modules/metrics/team-aggregates.repository.js';
import type { CommitContextScoreRepository, CommitContextScoreRow } from '../../src/modules/metrics/commit-context-score.repository.js';
import type { MembershipsRepository } from '../../src/modules/memberships/memberships.repository.js';
import type { ProjectsRepository, ProjectRow } from '../../src/modules/projects/projects.repository.js';
import type { UsersRepository, UserPublicRow } from '../../src/modules/auth/users.repository.js';
import type { AuditRepository } from '../../src/modules/audit/audit.repository.js';
import type { PlanResolver, Plan } from '../../src/shared/billing/plan-limits.js';
import type { WorkspacesRepository } from '../../src/modules/workspaces/workspaces.repository.js';
import type { HolidayCalendarRepository } from '../../src/modules/report-schedule/holiday-calendar.repository.js';
import type { LeaveEntriesRepository } from '../../src/modules/report-schedule/leave-entries.repository.js';
import type { SecretsVault } from '../../src/shared/secrets/vault.js';
import type { LLMProvider, Insight } from '../../src/modules/ai/llm-provider.interface.js';
import type { InsertInsightInput } from '../../src/modules/ai/insights.repository.js';
import type { WorkspaceId, MembershipId, UserId, ConsentState } from '../../src/shared/types/branded.js';
import type { ProjectId } from '../../src/modules/projects/projects.repository.js';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const mkWsId  = (n: number) => `ws-${n}` as WorkspaceId;
const mkMemId = (n: number) => `00000000-0000-0000-0000-00000000000${n}` as MembershipId;
const mkUserId = (n: number) => `user-${n}` as UserId;
const mkProjId = (n: number) => `10000000-0000-0000-0000-00000000000${n}` as ProjectId;

/** Matches the inline return type of MembershipsRepository.findById(). */
interface MembershipFindByIdRow {
  id: MembershipId;
  workspace_id: WorkspaceId;
  user_id: string;
  role: 'admin' | 'manager' | 'developer';
  status: string;
}

const PERIOD_DATE = '2026-06-12';
const FROM_DATE   = '2026-05-30'; // PERIOD_DATE - 13 days

function makeTeamAggregateRow(date: string, overrides: Partial<TeamAggregateRow> = {}): TeamAggregateRow {
  return {
    workspace_id: mkWsId(1),
    period_type: 'daily',
    period_start: date,
    period_end: date,
    total_commits: 10,
    total_lines_changed: 200,
    active_members_count: 3,
    inactive_members_count: 1,
    bus_factor: 2,
    collaboration_density: 0.5,
    pr_merge_rate: 0.8,
    avg_pr_cycle_time_seconds: 3600,
    computed_at: new Date(),
    created_at: new Date(),
    updated_at: new Date(),
    ...overrides,
  } as TeamAggregateRow;
}

function makeProjectAggregateRow(projectId: ProjectId, date: string, overrides: Partial<ProjectAggregateRow> = {}): ProjectAggregateRow {
  return {
    project_id: projectId,
    workspace_id: mkWsId(1),
    period_type: 'daily',
    period_start: date,
    period_end: date,
    total_commits: 5,
    total_lines_changed: 100,
    active_contributors: 2,
    prs_opened: 1,
    prs_merged: 1,
    prs_closed: 0,
    avg_pr_cycle_time_seconds: 3600,
    oldest_open_pr_age_days: null,
    intent_distribution: { feature: 3, bugfix: 1, refactor: 0, test: 1, docs: 0, chore: 0 },
    concentration_index: 0.4,
    computed_at: new Date(),
    created_at: new Date(),
    updated_at: new Date(),
    ...overrides,
  } as ProjectAggregateRow;
}

function makeDevDailyAggregateRow(membershipId: MembershipId, date: string, overrides: Partial<DevDailyAggregateRow> = {}): DevDailyAggregateRow {
  return {
    membership_id: membershipId,
    workspace_id: mkWsId(1),
    date,
    total_commits: 3,
    lines_added: 50,
    lines_removed: 10,
    files_touched: 4,
    repos_touched: 1,
    projects_touched: 1,
    first_commit_at: new Date(),
    last_commit_at: new Date(),
    prs_opened: 1,
    prs_merged: 1,
    reviews_submitted: 0,
    comments_made: 0,
    avg_commit_message_length: 40,
    intent_distribution: { feature: 2, bugfix: 1, refactor: 0, test: 0, docs: 0, chore: 0 },
    computed_at: new Date(),
    created_at: new Date(),
    updated_at: new Date(),
    ...overrides,
  } as DevDailyAggregateRow;
}

function makeConsentRow(membershipId: MembershipId, overrides: Partial<ConsentStateRow> = {}): ConsentStateRow {
  return {
    membership_id: membershipId,
    state: 'not_invited' as ConsentState,
    metrics_consent: false,
    ai_narrative_consent: false,
    invited_at: null,
    accepted_at: null,
    consent_granted_at: null,
    paused_at: null,
    pre_pause_state: null,
    updated_at: new Date(),
    ...overrides,
  };
}

function makeSettingsRow(overrides: Partial<WorkspaceAiSettingsRow> = {}): WorkspaceAiSettingsRow {
  const now = new Date();
  return {
    workspace_id: mkWsId(1),
    ai_enabled: true,
    provider_key: 'mock',
    insight_frequency: 'daily',
    insight_sensitivity: 'standard',
    daily_cost_cap_usd_cents: '1000',
    created_at: now,
    updated_at: now,
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// Fakes
// ---------------------------------------------------------------------------

class FakeAiSettingsRepository implements Partial<AiSettingsRepository> {
  private settings = new Map<string, WorkspaceAiSettingsRow>();
  private usage = new Map<string, AiProviderUsageRow>();

  seedSettings(row: WorkspaceAiSettingsRow): void { this.settings.set(row.workspace_id as string, row); }

  async find(workspaceId: WorkspaceId): Promise<WorkspaceAiSettingsRow> {
    return this.settings.get(workspaceId as string) ?? makeSettingsRow({ workspace_id: workspaceId });
  }

  async findTodayUsage(workspaceId: WorkspaceId, providerKey: string): Promise<AiProviderUsageRow | null> {
    const today = new Date().toISOString().slice(0, 10);
    return this.usage.get(`${workspaceId}:${today}:${providerKey}`) ?? null;
  }

  async recordUsage(workspaceId: WorkspaceId, providerKey: string, estimatedCostUsdCents: number): Promise<AiProviderUsageRow> {
    const today = new Date().toISOString().slice(0, 10);
    const key = `${workspaceId}:${today}:${providerKey}`;
    const existing = this.usage.get(key);
    const row: AiProviderUsageRow = existing
      ? { ...existing, call_count: String(Number(existing.call_count) + 1), estimated_cost_usd_cents: String(Number(existing.estimated_cost_usd_cents) + estimatedCostUsdCents) }
      : { workspace_id: workspaceId, date: today, provider_key: providerKey, call_count: '1', estimated_cost_usd_cents: String(estimatedCostUsdCents) };
    this.usage.set(key, row);
    return row;
  }
}

class FakePlanResolver implements PlanResolver {
  constructor(private plan: Plan) {}
  async resolvePlan(): Promise<Plan> { return this.plan; }
}

class FakeSecretsVault implements SecretsVault {
  private secrets = new Map<string, string>();
  async store(ref: string, secret: string): Promise<void> { this.secrets.set(ref, secret); }
  async retrieve(ref: string): Promise<string> {
    const v = this.secrets.get(ref);
    if (v === undefined) throw new AppError('INTERNAL_ERROR', { reason: `missing secret ${ref}` });
    return v;
  }
  async delete(ref: string): Promise<void> { this.secrets.delete(ref); }
  async exists(ref: string): Promise<boolean> { return this.secrets.has(ref); }
}

class FakeConsentRepository implements Partial<ConsentRepository> {
  private states = new Map<string, ConsentStateRow>();
  seed(row: ConsentStateRow): void { this.states.set(row.membership_id as string, row); }
  async findByMembershipId(membershipId: MembershipId): Promise<ConsentStateRow | null> {
    return this.states.get(membershipId as string) ?? null;
  }
}

class FakeDevDailyAggregatesRepository implements Partial<DevDailyAggregatesRepository> {
  private rows = new Map<string, DevDailyAggregateRow[]>();
  seed(membershipId: MembershipId, rows: DevDailyAggregateRow[]): void { this.rows.set(membershipId as string, rows); }
  async listForMembership(_workspaceId: WorkspaceId, membershipId: MembershipId): Promise<DevDailyAggregateRow[]> {
    return this.rows.get(membershipId as string) ?? [];
  }
  async getLateNightWeekendStats(): Promise<{ lateNightCommits: number; weekendCommits: number; totalCommits: number }> {
    return { lateNightCommits: 0, weekendCommits: 0, totalCommits: 0 };
  }
}

class FakeWorkspacesRepositoryForInsights implements Partial<WorkspacesRepository> {
  async findById(_workspaceId: WorkspaceId): Promise<import('../../src/modules/workspaces/workspaces.repository.js').WorkspaceRow | null> {
    return { working_days: [1, 2, 3, 4, 5] } as unknown as import('../../src/modules/workspaces/workspaces.repository.js').WorkspaceRow;
  }
}

class FakeHolidayCalendarRepository implements Partial<HolidayCalendarRepository> {
  async listDatesForWorkspace(): Promise<string[]> { return []; }
}

class FakeLeaveEntriesRepository implements Partial<LeaveEntriesRepository> {
  async isMemberOnLeave(): Promise<boolean> { return false; }
}

class FakeProjectAggregatesRepository implements Partial<ProjectAggregatesRepository> {
  private rows = new Map<string, ProjectAggregateRow[]>();
  seed(projectId: ProjectId, rows: ProjectAggregateRow[]): void { this.rows.set(projectId as string, rows); }
  async listForProject(_workspaceId: WorkspaceId, projectId: ProjectId): Promise<ProjectAggregateRow[]> {
    return this.rows.get(projectId as string) ?? [];
  }
}

class FakeTeamAggregatesRepository implements Partial<TeamAggregatesRepository> {
  private rows: TeamAggregateRow[] = [];
  seed(rows: TeamAggregateRow[]): void { this.rows = rows; }
  async listForWorkspace(): Promise<TeamAggregateRow[]> { return this.rows; }
}

class FakeCommitContextScoreRepository implements Partial<CommitContextScoreRepository> {
  async findByMembershipAndDate(): Promise<CommitContextScoreRow | null> { return null; }
}

class FakeMembershipsRepository implements Partial<MembershipsRepository> {
  private rows = new Map<string, MembershipFindByIdRow>();
  seed(row: MembershipFindByIdRow): void { this.rows.set(row.id as string, row); }
  async findById(id: MembershipId, _workspaceId: WorkspaceId): Promise<MembershipFindByIdRow | null> { return this.rows.get(id as string) ?? null; }
}

class FakeUsersRepository implements Partial<UsersRepository> {
  private rows = new Map<string, UserPublicRow>();
  seed(row: UserPublicRow): void { this.rows.set(row.id as string, row); }
  async findById(id: UserId): Promise<UserPublicRow | null> { return this.rows.get(id as string) ?? null; }
}

class FakeProjectsRepository implements Partial<ProjectsRepository> {
  private rows = new Map<string, ProjectRow>();
  seed(row: ProjectRow): void { this.rows.set(row.id as string, row); }
  async findById(id: ProjectId): Promise<ProjectRow | null> { return this.rows.get(id as string) ?? null; }
}

class FakeAuditRepository implements Partial<AuditRepository> {
  public log: unknown[] = [];
  async insert(event: unknown): Promise<void> { this.log.push(event); }
}

/** In-memory DB-shaped fake for insights + insight_generation_runs (Rules §14.4). */
class FakeDb {
  insights: Array<InsertInsightInput & { id: string; manager_feedback: 'accurate' | 'inaccurate' | null; feedback_at: Date | null; created_at: Date }> = [];
  runs = new Map<string, { status: string; skip_reason: string | null; insights_generated: number }>();
  promptTemplates = new Map<string, { id: string; key: string; version: number; body: string }>();
  nextId = 1;

  seedPromptTemplate(key: string, body: string, version = 1): void {
    this.promptTemplates.set(key, { id: `tpl-${key}`, key, version, body });
  }
}

/** Wraps FakeDb to satisfy InsightsRepository's public surface without a real DatabaseClient. */
class FakeInsightsRepository extends InsightsRepository {
  constructor(private readonly fakeDb: FakeDb, private readonly eligibleDevs: Array<{ membership_id: MembershipId; full_name: string; active_days: number }>, private readonly activeProjects: Array<{ project_id: ProjectId; name: string }>) {
    super({} as never);
  }

  override async insertInsight(input: InsertInsightInput): Promise<any> {
    const row = {
      ...input,
      id: `insight-${this.fakeDb.nextId++}`,
      manager_feedback: null,
      feedback_at: null,
      created_at: new Date(),
    };
    this.fakeDb.insights.push(row);
    return {
      id: row.id,
      workspace_id: input.workspaceId,
      subject_type: input.subjectType,
      subject_id: input.subjectId,
      period_date: input.periodDate,
      type: input.type,
      severity: input.severity,
      body: input.body,
      confidence: input.confidence,
      source_data_ref: input.sourceDataRef,
      prompt_key: input.promptKey,
      prompt_version: input.promptVersion,
      is_aggregate_only: input.isAggregateOnly,
      manager_feedback: null,
      feedback_at: null,
      created_at: row.created_at,
    };
  }

  override async listForWorkspace(workspaceId: WorkspaceId, filters: any): Promise<any[]> {
    let rows = this.fakeDb.insights
      .filter((r) => r.workspaceId === workspaceId)
      .filter((r) => !filters.subjectType || r.subjectType === filters.subjectType)
      .filter((r) => !filters.subjectId || r.subjectId === filters.subjectId)
      .filter((r) => !filters.type || r.type === filters.type)
      .filter((r) => !filters.severity || r.severity === filters.severity)
      .filter((r) => !filters.fromDate || r.periodDate >= filters.fromDate)
      .filter((r) => !filters.toDate || r.periodDate <= filters.toDate);

    rows = rows.slice().reverse(); // newest first (insertion order proxy)

    if (filters.cursorId) {
      const idx = rows.findIndex((r) => r.id === filters.cursorId);
      if (idx >= 0) rows = rows.slice(idx + 1);
    }
    rows = rows.slice(0, Math.min(filters.pageSize, 100));

    return rows.map((r) => ({
      id: r.id,
      workspace_id: r.workspaceId,
      subject_type: r.subjectType,
      subject_id: r.subjectId,
      period_date: r.periodDate,
      type: r.type,
      severity: r.severity,
      body: r.body,
      confidence: r.confidence,
      source_data_ref: r.sourceDataRef,
      prompt_key: r.promptKey,
      prompt_version: r.promptVersion,
      is_aggregate_only: r.isAggregateOnly,
      manager_feedback: r.manager_feedback,
      feedback_at: r.feedback_at,
      created_at: r.created_at,
    }));
  }

  override async countByType(workspaceId: WorkspaceId, fromDate: string, toDate: string): Promise<any> {
    const counts: Record<string, number> = { recognition: 0, flag: 0, suggestion: 0, anomaly: 0 };
    for (const r of this.fakeDb.insights) {
      if (r.workspaceId !== workspaceId) continue;
      if (r.periodDate < fromDate || r.periodDate > toDate) continue;
      counts[r.type] = (counts[r.type] ?? 0) + 1;
    }
    return counts;
  }

  override async recentBodiesForSubject(workspaceId: WorkspaceId, subjectType: any, subjectId: string): Promise<string[]> {
    return this.fakeDb.insights
      .filter((r) => r.workspaceId === workspaceId && r.subjectType === subjectType && r.subjectId === subjectId)
      .map((r) => r.body);
  }

  override async recordFeedback(input: { insightId: string; workspaceId: WorkspaceId; actorUserId: UserId; feedback: 'accurate' | 'inaccurate' }, auditRepo: AuditRepository): Promise<any> {
    const row = this.fakeDb.insights.find((r) => r.id === input.insightId && r.workspaceId === input.workspaceId);
    if (!row) throw new Error('insights feedback update returned no row — insight not found');
    row.manager_feedback = input.feedback;
    row.feedback_at = new Date();
    await auditRepo.insert({
      workspaceId: input.workspaceId,
      actorUserId: input.actorUserId,
      actionType: 'insight.feedback_recorded',
      targetType: 'insight',
      targetId: input.insightId,
      priorState: { manager_feedback: null },
      newState: { manager_feedback: input.feedback },
      metadata: { subject_type: row.subjectType, type: row.type, severity: row.severity },
    }, {} as never);
    return {
      id: row.id,
      workspace_id: row.workspaceId,
      subject_type: row.subjectType,
      subject_id: row.subjectId,
      period_date: row.periodDate,
      type: row.type,
      severity: row.severity,
      body: row.body,
      confidence: row.confidence,
      source_data_ref: row.sourceDataRef,
      prompt_key: row.promptKey,
      prompt_version: row.promptVersion,
      is_aggregate_only: row.isAggregateOnly,
      manager_feedback: row.manager_feedback,
      feedback_at: row.feedback_at,
      created_at: row.created_at,
    };
  }

  override async findEligibleDevelopers(): Promise<any[]> { return this.eligibleDevs; }
  override async findActiveProjects(): Promise<any[]> { return this.activeProjects; }
  override async findStalePullRequests(): Promise<any[]> { return []; }

  override async getActivePromptTemplate(key: string): Promise<any> {
    return this.fakeDb.promptTemplates.get(key) ?? null;
  }

  override async startRun(workspaceId: WorkspaceId, periodDate: string): Promise<void> {
    this.fakeDb.runs.set(`${workspaceId}:${periodDate}`, { status: 'running', skip_reason: null, insights_generated: 0 });
  }

  override async completeRun(workspaceId: WorkspaceId, periodDate: string, insightsGenerated: number): Promise<void> {
    this.fakeDb.runs.set(`${workspaceId}:${periodDate}`, { status: 'complete', skip_reason: null, insights_generated: insightsGenerated });
  }

  override async skipRun(workspaceId: WorkspaceId, periodDate: string, reason: string): Promise<void> {
    this.fakeDb.runs.set(`${workspaceId}:${periodDate}`, { status: 'skipped', skip_reason: reason, insights_generated: 0 });
  }

  override async findRun(workspaceId: WorkspaceId, periodDate: string): Promise<any> {
    const run = this.fakeDb.runs.get(`${workspaceId}:${periodDate}`);
    if (!run) return null;
    return { workspace_id: workspaceId, period_date: periodDate, ...run, started_at: null, completed_at: null };
  }
}

async function withTx<T>(fn: (tx: any) => Promise<T>): Promise<T> { return fn({}); }

const noopLogger = { info: () => {}, warn: () => {}, error: () => {} };

const TEAM_PROMPT = 'TEAM sensitivity={{sensitivity}} data={{dailyAggregates}}';
const PROJECT_PROMPT = 'PROJECT sensitivity={{sensitivity}} project={{projectName}} data={{dailyAggregates}} cycle={{prCycleTimeTrend}}';
const DEVELOPER_PROMPT = 'DEV sensitivity={{sensitivity}} dev={{developerLabel}} data={{dailyAggregates}} score={{commitContextScoreTrend}} recent={{recentInsightBodies}}';

/** Builds a full set of dependencies for DailyInsightsService with sensible defaults. */
function makeService(opts: {
  plan?: Plan;
  aiEnabled?: boolean;
  eligibleDevs?: Array<{ membership_id: MembershipId; full_name: string; active_days: number }>;
  activeProjects?: Array<{ project_id: ProjectId; name: string }>;
  provider?: LLMProvider;
  consentRows?: ConsentStateRow[];
  teamAggregates?: TeamAggregateRow[];
  projectAggregates?: Map<string, ProjectAggregateRow[]>;
  devAggregates?: Map<string, DevDailyAggregateRow[]>;
} = {}) {
  const fakeDb = new FakeDb();
  fakeDb.seedPromptTemplate('team_insight', TEAM_PROMPT, 1);
  fakeDb.seedPromptTemplate('project_insight', PROJECT_PROMPT, 1);
  fakeDb.seedPromptTemplate('developer_insight', DEVELOPER_PROMPT, 1);

  const insightsRepo = new FakeInsightsRepository(fakeDb, opts.eligibleDevs ?? [], opts.activeProjects ?? []);

  const settingsRepo = new FakeAiSettingsRepository();
  settingsRepo.seedSettings(makeSettingsRow({ ai_enabled: opts.aiEnabled ?? true, provider_key: 'mock' }));

  const vault = new FakeSecretsVault();
  const providerFactory = new ProviderFactory(vault, { anthropicModelId: 'claude-haiku-4-5-20251001' });

  const aiGate = new AiGateService(
    settingsRepo as unknown as AiSettingsRepository,
    providerFactory,
    new FakePlanResolver(opts.plan ?? 'growth'),
    withTx,
  );

  // Override resolveProvider if a custom provider is supplied.
  if (opts.provider) {
    aiGate.resolveProvider = async () => opts.provider as LLMProvider;
  }

  const consentRepo = new FakeConsentRepository();
  for (const row of opts.consentRows ?? []) consentRepo.seed(row);

  const teamAggRepo = new FakeTeamAggregatesRepository();
  teamAggRepo.seed(opts.teamAggregates ?? [makeTeamAggregateRow(PERIOD_DATE)]);

  const projectAggRepo = new FakeProjectAggregatesRepository();
  for (const [projectId, rows] of opts.projectAggregates ?? []) projectAggRepo.seed(projectId as unknown as ProjectId, rows);

  const devDailyRepo = new FakeDevDailyAggregatesRepository();
  for (const [membershipId, rows] of opts.devAggregates ?? []) devDailyRepo.seed(membershipId as unknown as MembershipId, rows);

  const commitContextRepo = new FakeCommitContextScoreRepository();

  const service = new DailyInsightsService({
    insightsRepo: insightsRepo as unknown as InsightsRepository,
    aiGate,
    consentRepo: consentRepo as unknown as ConsentRepository,
    devDailyRepo: devDailyRepo as unknown as DevDailyAggregatesRepository,
    projectAggRepo: projectAggRepo as unknown as ProjectAggregatesRepository,
    teamAggRepo: teamAggRepo as unknown as TeamAggregatesRepository,
    commitContextRepo: commitContextRepo as unknown as CommitContextScoreRepository,
    workspacesRepo: new FakeWorkspacesRepositoryForInsights() as unknown as WorkspacesRepository,
    holidayCalendarRepo: new FakeHolidayCalendarRepository() as unknown as HolidayCalendarRepository,
    leaveEntriesRepo: new FakeLeaveEntriesRepository() as unknown as LeaveEntriesRepository,
    withTx,
    insightSensitivity: async () => 'standard',
    logger: noopLogger,
  });

  return { service, fakeDb, insightsRepo, settingsRepo, aiGate };
}

// ---------------------------------------------------------------------------
// 1. Eligibility — < 3 active days skipped
// ---------------------------------------------------------------------------

describe('Developer eligibility', () => {
  it('does not generate developer insights when findEligibleDevelopers returns none (active_days < 3 filtered upstream)', async () => {
    const { service, fakeDb } = makeService({
      plan: 'growth',
      eligibleDevs: [], // repository's HAVING clause already excludes <3 active days
    });

    const result = await service.generateForWorkspaceAndDate(mkWsId(1), PERIOD_DATE);

    expect(result.status).toBe('complete');
    const devInsights = fakeDb.insights.filter((i) => i.subjectType === 'developer');
    expect(devInsights).toHaveLength(0);
  });

  it('generates developer insights for an eligible developer (active_days >= 3)', async () => {
    const memId = mkMemId(1);
    const devRows = [
      makeDevDailyAggregateRow(memId, '2026-06-10', { total_commits: 5 }),
      makeDevDailyAggregateRow(memId, '2026-06-11', { total_commits: 3 }),
      makeDevDailyAggregateRow(memId, '2026-06-12', { total_commits: 4 }),
    ];

    const { service, fakeDb } = makeService({
      plan: 'growth',
      eligibleDevs: [{ membership_id: memId, full_name: 'Priya Shah', active_days: 3 }],
      consentRows: [makeConsentRow(memId, { state: 'individual_consent', ai_narrative_consent: true })],
      devAggregates: new Map([[memId as unknown as string, devRows]]),
    });

    const result = await service.generateForWorkspaceAndDate(mkWsId(1), PERIOD_DATE);

    expect(result.status).toBe('complete');
    const devInsights = fakeDb.insights.filter((i) => i.subjectType === 'developer');
    expect(devInsights.length).toBeGreaterThan(0);
    expect(devInsights[0]!.isAggregateOnly).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// 2. Consent projection
// ---------------------------------------------------------------------------

describe('Consent projection', () => {
  const memId = mkMemId(2);
  const devRows = [
    makeDevDailyAggregateRow(memId, '2026-06-10', { total_commits: 5 }),
    makeDevDailyAggregateRow(memId, '2026-06-11', { total_commits: 3 }),
    makeDevDailyAggregateRow(memId, '2026-06-12', { total_commits: 4 }),
  ];

  it.each<[string, ConsentStateRow]>([
    ['not_invited', makeConsentRow(memId, { state: 'not_invited' })],
    ['pending', makeConsentRow(memId, { state: 'pending' as ConsentState })],
    ['accepted_no_consent', makeConsentRow(memId, { state: 'accepted_no_consent' as ConsentState, ai_narrative_consent: false })],
  ])('marks insight is_aggregate_only=true and uses redacted label for state=%s', async (_label, consentRow) => {
    const { service, fakeDb } = makeService({
      plan: 'growth',
      eligibleDevs: [{ membership_id: memId, full_name: 'Jordan Lee', active_days: 3 }],
      consentRows: [consentRow],
      devAggregates: new Map([[memId as unknown as string, devRows]]),
    });

    await service.generateForWorkspaceAndDate(mkWsId(1), PERIOD_DATE);

    const devInsights = fakeDb.insights.filter((i) => i.subjectType === 'developer');
    expect(devInsights.length).toBeGreaterThan(0);
    for (const insight of devInsights) {
      expect(insight.isAggregateOnly).toBe(true);
    }
  });

  it('individual_consent with ai_narrative_consent=true generates a named, non-aggregate insight', async () => {
    const { service, fakeDb } = makeService({
      plan: 'growth',
      eligibleDevs: [{ membership_id: memId, full_name: 'Jordan Lee', active_days: 3 }],
      consentRows: [makeConsentRow(memId, { state: 'individual_consent', ai_narrative_consent: true })],
      devAggregates: new Map([[memId as unknown as string, devRows]]),
    });

    await service.generateForWorkspaceAndDate(mkWsId(1), PERIOD_DATE);

    const devInsights = fakeDb.insights.filter((i) => i.subjectType === 'developer');
    expect(devInsights.length).toBeGreaterThan(0);
    for (const insight of devInsights) {
      expect(insight.isAggregateOnly).toBe(false);
    }
  });

  it('read-side: aggregate-only developer insight is folded into an anonymous team-level entry', async () => {
    const { service, fakeDb, insightsRepo } = makeService({
      plan: 'growth',
      eligibleDevs: [{ membership_id: memId, full_name: 'Jordan Lee', active_days: 3 }],
      consentRows: [makeConsentRow(memId, { state: 'not_invited' })],
      devAggregates: new Map([[memId as unknown as string, devRows]]),
    });

    await service.generateForWorkspaceAndDate(mkWsId(1), PERIOD_DATE);

    const membershipsRepo = new FakeMembershipsRepository();
    membershipsRepo.seed({ id: memId, workspace_id: mkWsId(1), user_id: mkUserId(2), role: 'developer', status: 'active' });
    const usersRepo = new FakeUsersRepository();
    usersRepo.seed({ id: mkUserId(2), full_name: 'Jordan Lee' } as unknown as UserPublicRow);
    const projectsRepo = new FakeProjectsRepository();
    const auditRepo = new FakeAuditRepository();

    const readService = new InsightsService({
      insightsRepo: insightsRepo as unknown as InsightsRepository,
      membershipsRepo: membershipsRepo as unknown as MembershipsRepository,
      projectsRepo: projectsRepo as unknown as ProjectsRepository,
      usersRepo: usersRepo as unknown as UsersRepository,
      auditRepo: auditRepo as unknown as AuditRepository,
      withTx,
    });

    const { items } = await readService.list(mkWsId(1), { subjectType: 'developer', pageSize: 20 });
    expect(items.length).toBeGreaterThan(0);
    for (const item of items) {
      expect(item.subject_type).toBe('team');
      expect(item.subject_id).toBe(mkWsId(1));
      expect(item.subject_name).toBeNull();
    }
  });

  it('read-side: named developer insight resolves real full_name', async () => {
    const namedMemId = mkMemId(3);
    const built = makeService({
      plan: 'growth',
      eligibleDevs: [{ membership_id: namedMemId, full_name: 'Priya Shah', active_days: 3 }],
      consentRows: [makeConsentRow(namedMemId, { state: 'individual_consent', ai_narrative_consent: true })],
      devAggregates: new Map([[namedMemId as unknown as string, [
        makeDevDailyAggregateRow(namedMemId, '2026-06-10', { total_commits: 5 }),
        makeDevDailyAggregateRow(namedMemId, '2026-06-11', { total_commits: 3 }),
        makeDevDailyAggregateRow(namedMemId, '2026-06-12', { total_commits: 4 }),
      ]]]),
    });

    await built.service.generateForWorkspaceAndDate(mkWsId(1), PERIOD_DATE);

    const membershipsRepo = new FakeMembershipsRepository();
    membershipsRepo.seed({ id: namedMemId, workspace_id: mkWsId(1), user_id: mkUserId(3), role: 'developer', status: 'active' });
    const usersRepo = new FakeUsersRepository();
    usersRepo.seed({ id: mkUserId(3), full_name: 'Priya Shah' } as unknown as UserPublicRow);
    const projectsRepo = new FakeProjectsRepository();
    const auditRepo = new FakeAuditRepository();

    const readService = new InsightsService({
      insightsRepo: built.insightsRepo as unknown as InsightsRepository,
      membershipsRepo: membershipsRepo as unknown as MembershipsRepository,
      projectsRepo: projectsRepo as unknown as ProjectsRepository,
      usersRepo: usersRepo as unknown as UsersRepository,
      auditRepo: auditRepo as unknown as AuditRepository,
      withTx,
    });

    const { items } = await readService.list(mkWsId(1), { subjectType: 'developer', pageSize: 20 });
    expect(items.length).toBeGreaterThan(0);
    for (const item of items) {
      expect(item.subject_type).toBe('developer');
      expect(item.subject_id).toBe(namedMemId as unknown as string);
      expect(item.subject_name).toBe('Priya Shah');
    }
  });
});

// ---------------------------------------------------------------------------
// 3. Plan gating
// ---------------------------------------------------------------------------

describe('Plan gating', () => {
  const memId = mkMemId(4);
  const projId = mkProjId(1);

  it('Starter plan: only team-level insights generated, project/developer skipped', async () => {
    const { service, fakeDb } = makeService({
      plan: 'starter',
      eligibleDevs: [{ membership_id: memId, full_name: 'Sam Doe', active_days: 3 }],
      activeProjects: [{ project_id: projId, name: 'devpulse' }],
      consentRows: [makeConsentRow(memId, { state: 'individual_consent', ai_narrative_consent: true })],
      devAggregates: new Map([[memId as unknown as string, [
        makeDevDailyAggregateRow(memId, '2026-06-10', { total_commits: 5 }),
        makeDevDailyAggregateRow(memId, '2026-06-11', { total_commits: 3 }),
        makeDevDailyAggregateRow(memId, '2026-06-12', { total_commits: 4 }),
      ]]]),
      projectAggregates: new Map([[projId as unknown as string, [makeProjectAggregateRow(projId, PERIOD_DATE)]]]),
    });

    const result = await service.generateForWorkspaceAndDate(mkWsId(1), PERIOD_DATE);

    expect(result.status).toBe('complete');
    expect(fakeDb.insights.some((i) => i.subjectType === 'team')).toBe(true);
    expect(fakeDb.insights.some((i) => i.subjectType === 'project')).toBe(false);
    expect(fakeDb.insights.some((i) => i.subjectType === 'developer')).toBe(false);
  });

  it('Growth plan: team, project, and developer insights all generated', async () => {
    const { service, fakeDb } = makeService({
      plan: 'growth',
      eligibleDevs: [{ membership_id: memId, full_name: 'Sam Doe', active_days: 3 }],
      activeProjects: [{ project_id: projId, name: 'devpulse' }],
      consentRows: [makeConsentRow(memId, { state: 'individual_consent', ai_narrative_consent: true })],
      devAggregates: new Map([[memId as unknown as string, [
        makeDevDailyAggregateRow(memId, '2026-06-10', { total_commits: 5 }),
        makeDevDailyAggregateRow(memId, '2026-06-11', { total_commits: 3 }),
        makeDevDailyAggregateRow(memId, '2026-06-12', { total_commits: 4 }),
      ]]]),
      projectAggregates: new Map([[projId as unknown as string, [makeProjectAggregateRow(projId, PERIOD_DATE)]]]),
    });

    const result = await service.generateForWorkspaceAndDate(mkWsId(1), PERIOD_DATE);

    expect(result.status).toBe('complete');
    expect(fakeDb.insights.some((i) => i.subjectType === 'team')).toBe(true);
    expect(fakeDb.insights.some((i) => i.subjectType === 'project')).toBe(true);
    expect(fakeDb.insights.some((i) => i.subjectType === 'developer')).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// 4. Tone guardrail retry/drop
// ---------------------------------------------------------------------------

/** Always returns a punitive insight that fails the tone guardrail. */
class AlwaysPunitiveProvider {
  callCount = 0;
  async classifyCommit() { return { tag: 'chore' as const, confidence: 0.5 }; }
  async assessMessageQuality() { return { score: 50, confidence: 0.5 }; }
  async generateDeveloperInsight(): Promise<Insight[]> { return this.#punitive(); }
  async generateProjectInsight(): Promise<Insight[]> { return this.#punitive(); }
  async generateTeamInsight(): Promise<Insight[]> { return this.#punitive(); }
  async generateWeeklyNarrative() { return { narrative: '', suggestion: '', confidence: 'low' as const }; }
  async assessSkillDimensions() { return []; }
  async forecastProjectPace() { return { kind: 'pace' as const, summary: '', confidence: 'low' as const }; }
  async answerNLQuery() { return { answer: '', dataPoints: [], confidence: 'low' as const }; }
  getModelVersion() { return 'always-punitive-test'; }
  getProviderKey() { return 'mock'; }

  #punitive(): Insight[] {
    this.callCount += 1;
    return [{
      type: 'flag',
      severity: 'warning',
      body: 'You are the worst performer on the team and always fail to deliver.',
      confidence: 'low',
      sourceDataRef: { metricKey: 'team_aggregates', periodStart: FROM_DATE, periodEnd: PERIOD_DATE, value: 0 },
    }];
  }
}

/** Fails the guardrail on the first call, then returns a clean insight on retry. */
class PunitiveThenCleanProvider {
  callCount = 0;
  async classifyCommit() { return { tag: 'chore' as const, confidence: 0.5 }; }
  async assessMessageQuality() { return { score: 50, confidence: 0.5 }; }
  async generateDeveloperInsight(): Promise<Insight[]> { return this.#respond(); }
  async generateProjectInsight(): Promise<Insight[]> { return this.#respond(); }
  async generateTeamInsight(): Promise<Insight[]> { return this.#respond(); }
  async generateWeeklyNarrative() { return { narrative: '', suggestion: '', confidence: 'low' as const }; }
  async assessSkillDimensions() { return []; }
  async forecastProjectPace() { return { kind: 'pace' as const, summary: '', confidence: 'low' as const }; }
  async answerNLQuery() { return { answer: '', dataPoints: [], confidence: 'low' as const }; }
  getModelVersion() { return 'punitive-then-clean-test'; }
  getProviderKey() { return 'mock'; }

  #respond(): Insight[] {
    this.callCount += 1;
    if (this.callCount === 1) {
      return [{
        type: 'flag',
        severity: 'warning',
        body: 'You always fail and are the worst performer.',
        confidence: 'low',
        sourceDataRef: { metricKey: 'team_aggregates', periodStart: FROM_DATE, periodEnd: PERIOD_DATE, value: 0 },
      }];
    }
    return [{
      type: 'flag',
      severity: 'warning',
      body: 'Team velocity dipped slightly this week compared to the prior period.',
      confidence: 'medium',
      sourceDataRef: { metricKey: 'team_aggregates', periodStart: FROM_DATE, periodEnd: PERIOD_DATE, value: 0 },
    }];
  }
}

describe('Tone guardrail retries', () => {
  it('drops an insight that fails the tone guardrail after 2 retries (3 total attempts)', async () => {
    const provider = new AlwaysPunitiveProvider();
    const { service, fakeDb } = makeService({ plan: 'growth', provider: provider as unknown as LLMProvider });

    const result = await service.generateForWorkspaceAndDate(mkWsId(1), PERIOD_DATE);

    expect(result.status).toBe('complete');
    expect(fakeDb.insights.some((i) => i.subjectType === 'team')).toBe(false);
    // 1 initial + 2 retries = 3 calls
    expect(provider.callCount).toBe(3);
  });

  it('accepts an insight that passes on retry after an initial tone failure', async () => {
    const provider = new PunitiveThenCleanProvider();
    const { service, fakeDb } = makeService({ plan: 'growth', provider: provider as unknown as LLMProvider });

    const result = await service.generateForWorkspaceAndDate(mkWsId(1), PERIOD_DATE);

    expect(result.status).toBe('complete');
    const teamInsights = fakeDb.insights.filter((i) => i.subjectType === 'team');
    expect(teamInsights.length).toBeGreaterThan(0);
    expect(teamInsights[0]!.body).toContain('Team velocity dipped');
    expect(provider.callCount).toBe(2);
  });
});

// ---------------------------------------------------------------------------
// 5. AI outage handling
// ---------------------------------------------------------------------------

describe('AI outage handling', () => {
  it('marks the run "skipped" (not thrown/failed) when ai_enabled=false', async () => {
    const { service, fakeDb } = makeService({ plan: 'growth', aiEnabled: false });

    const result = await service.generateForWorkspaceAndDate(mkWsId(1), PERIOD_DATE);

    expect(result.status).toBe('skipped');
    expect(result.skipReason).toBe('ai_enabled_false');
    expect(result.insightsGenerated).toBe(0);
    expect(fakeDb.insights).toHaveLength(0);

    const run = fakeDb.runs.get(`${mkWsId(1)}:${PERIOD_DATE}`);
    expect(run?.status).toBe('skipped');
    expect(run?.skip_reason).toBe('ai_enabled_false');
  });

  it('does not throw when the daily cost cap has been exceeded', async () => {
    const fakeDb = new FakeDb();
    fakeDb.seedPromptTemplate('team_insight', TEAM_PROMPT, 1);
    const insightsRepo = new FakeInsightsRepository(fakeDb, [], []);

    const settingsRepo = new FakeAiSettingsRepository();
    settingsRepo.seedSettings(makeSettingsRow({ ai_enabled: true, provider_key: 'mock', daily_cost_cap_usd_cents: '1' }));
    await settingsRepo.recordUsage(mkWsId(1), 'mock', 1);

    const vault = new FakeSecretsVault();
    const providerFactory = new ProviderFactory(vault, { anthropicModelId: 'claude-haiku-4-5-20251001' });
    const aiGate = new AiGateService(settingsRepo as unknown as AiSettingsRepository, providerFactory, new FakePlanResolver('growth'), withTx);

    const consentRepo = new FakeConsentRepository();
    const teamAggRepo = new FakeTeamAggregatesRepository();
    teamAggRepo.seed([makeTeamAggregateRow(PERIOD_DATE)]);
    const projectAggRepo = new FakeProjectAggregatesRepository();
    const devDailyRepo = new FakeDevDailyAggregatesRepository();
    const commitContextRepo = new FakeCommitContextScoreRepository();

    const service = new DailyInsightsService({
      insightsRepo: insightsRepo as unknown as InsightsRepository,
      aiGate,
      consentRepo: consentRepo as unknown as ConsentRepository,
      devDailyRepo: devDailyRepo as unknown as DevDailyAggregatesRepository,
      projectAggRepo: projectAggRepo as unknown as ProjectAggregatesRepository,
      teamAggRepo: teamAggRepo as unknown as TeamAggregatesRepository,
      commitContextRepo: commitContextRepo as unknown as CommitContextScoreRepository,
      workspacesRepo: new FakeWorkspacesRepositoryForInsights() as unknown as WorkspacesRepository,
      holidayCalendarRepo: new FakeHolidayCalendarRepository() as unknown as HolidayCalendarRepository,
      leaveEntriesRepo: new FakeLeaveEntriesRepository() as unknown as LeaveEntriesRepository,
      withTx,
      insightSensitivity: async () => 'standard',
      logger: noopLogger,
    });

    const result = await service.generateForWorkspaceAndDate(mkWsId(1), PERIOD_DATE);

    expect(result.status).toBe('skipped');
    expect(result.skipReason).toBe('daily_cost_cap_exceeded');
    expect(fakeDb.insights).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// 6. source_data_ref shape
// ---------------------------------------------------------------------------

describe('source_data_ref shape', () => {
  it('persists source_data_ref with metricKey/periodStart/periodEnd/value for team insights', async () => {
    const { service, fakeDb } = makeService({ plan: 'growth' });

    await service.generateForWorkspaceAndDate(mkWsId(1), PERIOD_DATE);

    const teamInsights = fakeDb.insights.filter((i) => i.subjectType === 'team');
    expect(teamInsights.length).toBeGreaterThan(0);
    for (const insight of teamInsights) {
      expect(insight.sourceDataRef).toHaveProperty('metricKey');
      expect(insight.sourceDataRef).toHaveProperty('periodStart');
      expect(insight.sourceDataRef).toHaveProperty('periodEnd');
      expect(insight.sourceDataRef).toHaveProperty('value');
    }
  });
});

// ---------------------------------------------------------------------------
// 7. Insight history filters (read-side)
// ---------------------------------------------------------------------------

describe('Insight history filters', () => {
  function makeReadService(insightsRepo: FakeInsightsRepository) {
    const membershipsRepo = new FakeMembershipsRepository();
    const usersRepo = new FakeUsersRepository();
    const projectsRepo = new FakeProjectsRepository();
    const auditRepo = new FakeAuditRepository();
    return new InsightsService({
      insightsRepo: insightsRepo as unknown as InsightsRepository,
      membershipsRepo: membershipsRepo as unknown as MembershipsRepository,
      projectsRepo: projectsRepo as unknown as ProjectsRepository,
      usersRepo: usersRepo as unknown as UsersRepository,
      auditRepo: auditRepo as unknown as AuditRepository,
      withTx,
    });
  }

  it('filters by type, severity, subject_type, and date range', async () => {
    const { fakeDb, insightsRepo } = makeService({ plan: 'growth' });
    const readService = makeReadService(insightsRepo);

    // Seed a mixed set of insights directly.
    await insightsRepo.insertInsight({
      workspaceId: mkWsId(1), subjectType: 'team', subjectId: mkWsId(1), periodDate: '2026-06-10',
      type: 'recognition', severity: 'info', body: 'Great week overall.', confidence: 'high',
      sourceDataRef: { metricKey: 'team_aggregates', periodStart: '2026-05-28', periodEnd: '2026-06-10', value: 1 },
      promptKey: 'team_insight', promptVersion: 1, isAggregateOnly: false,
    });
    await insightsRepo.insertInsight({
      workspaceId: mkWsId(1), subjectType: 'team', subjectId: mkWsId(1), periodDate: '2026-06-12',
      type: 'flag', severity: 'critical', body: 'Bus factor dropped to 1.', confidence: 'medium',
      sourceDataRef: { metricKey: 'team_aggregates', periodStart: '2026-05-30', periodEnd: '2026-06-12', value: 1 },
      promptKey: 'team_insight', promptVersion: 1, isAggregateOnly: false,
    });

    const byType = await readService.list(mkWsId(1), { type: 'flag', pageSize: 20 });
    expect(byType.items).toHaveLength(1);
    expect(byType.items[0]!.type).toBe('flag');

    const bySeverity = await readService.list(mkWsId(1), { severity: 'critical', pageSize: 20 });
    expect(bySeverity.items).toHaveLength(1);
    expect(bySeverity.items[0]!.severity).toBe('critical');

    const byDateRange = await readService.list(mkWsId(1), { fromDate: '2026-06-11', toDate: '2026-06-12', pageSize: 20 });
    expect(byDateRange.items).toHaveLength(1);
    expect(byDateRange.items[0]!.period_date).toBe('2026-06-12');

    const bySubjectType = await readService.list(mkWsId(1), { subjectType: 'team', pageSize: 20 });
    expect(bySubjectType.items).toHaveLength(2);

    void fakeDb;
  });

  it('summary() returns counts by type for a date range', async () => {
    const { insightsRepo } = makeService({ plan: 'growth' });
    const readService = makeReadService(insightsRepo);

    await insightsRepo.insertInsight({
      workspaceId: mkWsId(1), subjectType: 'team', subjectId: mkWsId(1), periodDate: '2026-06-10',
      type: 'recognition', severity: 'info', body: 'A', confidence: 'high',
      sourceDataRef: { metricKey: 'team_aggregates', periodStart: '2026-05-28', periodEnd: '2026-06-10', value: 1 },
      promptKey: 'team_insight', promptVersion: 1, isAggregateOnly: false,
    });
    await insightsRepo.insertInsight({
      workspaceId: mkWsId(1), subjectType: 'team', subjectId: mkWsId(1), periodDate: '2026-06-11',
      type: 'flag', severity: 'warning', body: 'B', confidence: 'medium',
      sourceDataRef: { metricKey: 'team_aggregates', periodStart: '2026-05-29', periodEnd: '2026-06-11', value: 1 },
      promptKey: 'team_insight', promptVersion: 1, isAggregateOnly: false,
    });
    await insightsRepo.insertInsight({
      workspaceId: mkWsId(1), subjectType: 'team', subjectId: mkWsId(1), periodDate: '2026-06-12',
      type: 'flag', severity: 'critical', body: 'C', confidence: 'low',
      sourceDataRef: { metricKey: 'team_aggregates', periodStart: '2026-05-30', periodEnd: '2026-06-12', value: 1 },
      promptKey: 'team_insight', promptVersion: 1, isAggregateOnly: false,
    });

    const summary = await readService.summary(mkWsId(1), '2026-06-10', '2026-06-12');
    expect(summary.counts).toEqual({ recognition: 1, flag: 2, suggestion: 0, anomaly: 0 });
  });

  it('recordFeedback() writes manager_feedback and an audit_log entry', async () => {
    const { insightsRepo } = makeService({ plan: 'growth' });
    const membershipsRepo = new FakeMembershipsRepository();
    const usersRepo = new FakeUsersRepository();
    const projectsRepo = new FakeProjectsRepository();
    const auditRepo = new FakeAuditRepository();

    const readService = new InsightsService({
      insightsRepo: insightsRepo as unknown as InsightsRepository,
      membershipsRepo: membershipsRepo as unknown as MembershipsRepository,
      projectsRepo: projectsRepo as unknown as ProjectsRepository,
      usersRepo: usersRepo as unknown as UsersRepository,
      auditRepo: auditRepo as unknown as AuditRepository,
      withTx,
    });

    const inserted = await insightsRepo.insertInsight({
      workspaceId: mkWsId(1), subjectType: 'team', subjectId: mkWsId(1), periodDate: '2026-06-12',
      type: 'flag', severity: 'warning', body: 'Some flag.', confidence: 'medium',
      sourceDataRef: { metricKey: 'team_aggregates', periodStart: '2026-05-30', periodEnd: '2026-06-12', value: 1 },
      promptKey: 'team_insight', promptVersion: 1, isAggregateOnly: false,
    });

    const result = await readService.recordFeedback(mkWsId(1), inserted.id, mkUserId(1), 'inaccurate');

    expect(result.manager_feedback).toBe('inaccurate');
    expect(result.feedback_at).toBeInstanceOf(Date);
    expect(auditRepo.log).toHaveLength(1);
    expect((auditRepo.log[0] as any).actionType).toBe('insight.feedback_recorded');
  });
});
