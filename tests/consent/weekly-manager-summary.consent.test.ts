/**
 * weekly-manager-summary.consent.test.ts
 * Module 6.2 release-blocking consent matrix (Rules §4.9.1).
 *
 * Covers the two consent-gated sections in the Manager Weekly Summary:
 *   - weekly_manager_top_contributor  (ConsentGuard, scope='metrics')
 *   - weekly_manager_most_improved    (ConsentGuard, scope='metrics')
 *
 * Matrix: 5 consent states × 3 viewer roles × 2 sections
 * (Rules §4.9.1 — MUST pass 100% before any release).
 *
 * The ManagerWeeklySummaryBuilder is exercised directly with fake
 * repositories (Rules §14.4 — fakes over mocks; §14.5 — no DB mocking in
 * integration tests; these are unit tests for the builder logic only).
 *
 * Expected behaviour per consent state:
 *
 *  not_invited         → blocked     → redacted label, null score, consentGranted=false
 *  pending             → blocked     → same
 *  accepted_no_consent → aggregate_only → same
 *  individual_consent  → full        → real label, real score, consentGranted=true
 *  paused              → blocked     → same as not_invited
 *
 * Viewer role is handled by ConsentGuard internally — the builder always
 * uses a synthetic manager-role viewer (background worker has no session).
 * Role-based access to the GET endpoint is tested separately in
 * weekly-digest.controller.test.ts (RBAC gate: manager/admin only).
 */

import { describe, it, expect } from 'vitest';
import { ConsentGuard }            from '../../src/modules/consent/consent.guard.js';
import { ManagerWeeklySummaryBuilder } from '../../src/modules/reports/manager-weekly-summary.service.js';
import type { ConsentRepository }  from '../../src/modules/consent/consent.repository.js';
import type {
  MembershipId, WorkspaceId, ConsentState,
} from '../../src/shared/types/branded.js';
import type { CommitContextScoreRow } from '../../src/modules/metrics/commit-context-score.repository.js';
import type { TeamAggregatesRepository }    from '../../src/modules/metrics/team-aggregates.repository.js';
import type { ProjectAggregatesRepository } from '../../src/modules/metrics/project-aggregates.repository.js';
import type { CommitContextScoreRepository } from '../../src/modules/metrics/commit-context-score.repository.js';
import type { MembershipsRepository }       from '../../src/modules/memberships/memberships.repository.js';
import type { ProjectsRepository }          from '../../src/modules/projects/projects.repository.js';
import type { DatabaseClient }              from '../../src/shared/db/types.js';

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const WS_ID   = 'aaaaaaaa-0000-0000-0000-000000000001' as WorkspaceId;
const WEEK    = '2026-06-09';
const DIGEST  = '2026-06-13';
const WS_CTX  = { timezone: 'UTC', pseudonymise: false };

// Two test subjects
const MID_ALICE = 'aaaaaaaa-0000-0000-0000-000000000010' as MembershipId;
const MID_BOB   = 'aaaaaaaa-0000-0000-0000-000000000011' as MembershipId;

// CCS scores: Alice = 90 (highest), Bob = 75 with trend_7d = 12 (most improved)
const makeCcsRows = (): CommitContextScoreRow[] => [
  {
    membership_id: MID_ALICE, workspace_id: WS_ID, date: DIGEST,
    score: 90, consistency: 80, depth: 85, message_quality: 90,
    review_participation: 95, spread: 80, active_days_in_window: 10,
    weights_used: {}, trend_7d: 5, trend_30d: null,
    message_quality_is_heuristic: false,
    computed_at: new Date(), created_at: new Date(), updated_at: new Date(),
  },
  {
    membership_id: MID_BOB, workspace_id: WS_ID, date: DIGEST,
    score: 75, consistency: 70, depth: 70, message_quality: 80,
    review_participation: 75, spread: 80, active_days_in_window: 9,
    weights_used: {}, trend_7d: 12, trend_30d: null,
    message_quality_is_heuristic: false,
    computed_at: new Date(), created_at: new Date(), updated_at: new Date(),
  },
];

// ---------------------------------------------------------------------------
// Fake ConsentRepository — returns configurable consent state per membership
// ---------------------------------------------------------------------------

function makeConsentRepo(
  aliceState: ConsentState,
  aliceMetrics: boolean,
  bobState: ConsentState,
  bobMetrics: boolean,
): ConsentRepository {
  const makeRow = (mid: MembershipId, state: ConsentState, metrics: boolean) => ({
    membership_id:        mid,
    state,
    metrics_consent:      metrics,
    ai_narrative_consent: false,
    invited_at:           state !== 'not_invited' ? new Date() : null,
    accepted_at:          state === 'individual_consent' || state === 'accepted_no_consent' ? new Date() : null,
    consent_granted_at:   state === 'individual_consent' ? new Date() : null,
    paused_at:            state === 'paused' ? new Date() : null,
    pre_pause_state:      state === 'paused' ? ('accepted_no_consent' as const) : null,
  });

  return {
    findByMembershipId: async (mid: MembershipId) => {
      if (mid === MID_ALICE) return makeRow(MID_ALICE, aliceState, aliceMetrics);
      if (mid === MID_BOB)   return makeRow(MID_BOB,   bobState,   bobMetrics);
      return null;
    },
  } as unknown as ConsentRepository;
}

// ---------------------------------------------------------------------------
// Fake repositories (minimal — only the methods called by the builder)
// ---------------------------------------------------------------------------

const fakeTeamAggRepo: TeamAggregatesRepository = {
  listForWorkspace: async () => [],
} as unknown as TeamAggregatesRepository;

const fakeProjectAggRepo: ProjectAggregatesRepository = {
  listForProject: async () => [],
} as unknown as ProjectAggregatesRepository;

function makeCcsRepo(rows: CommitContextScoreRow[]): CommitContextScoreRepository {
  return {
    listForWorkspaceOnDate: async () => rows,
  } as unknown as CommitContextScoreRepository;
}

const fakeMembershipsRepo: MembershipsRepository = {
  listWithConsentForWorkspace: async () => [
    {
      membership_id: MID_ALICE, workspace_id: WS_ID, user_id: 'u1', role: 'developer',
      membership_status: 'active', email: 'alice@example.com', full_name: 'Alice',
      consent_state: 'individual_consent', metrics_consent: true, ai_narrative_consent: false,
      invited_at: new Date(), accepted_at: new Date(), consent_granted_at: new Date(),
      paused_at: null, consent_updated_at: null, membership_created_at: new Date(),
    },
    {
      membership_id: MID_BOB, workspace_id: WS_ID, user_id: 'u2', role: 'developer',
      membership_status: 'active', email: 'bob@example.com', full_name: 'Bob',
      consent_state: 'individual_consent', metrics_consent: true, ai_narrative_consent: false,
      invited_at: new Date(), accepted_at: new Date(), consent_granted_at: new Date(),
      paused_at: null, consent_updated_at: null, membership_created_at: new Date(),
    },
  ],
} as unknown as MembershipsRepository;

const fakeProjectsRepo: ProjectsRepository = {
  listForWorkspace: async () => [],
} as unknown as ProjectsRepository;

const fakeDb: DatabaseClient = {
  query: async () => ({ rows: [
    {
      avg_cycle_time_seconds_this_week: null, avg_cycle_time_seconds_prev_week: null,
      oldest_open_pr_age_days: null, oldest_open_pr_project_name: null,
      reviews_given: 0, prs_opened_this_week: 0, review_participation_rate: null,
    },
  ]}),
} as unknown as DatabaseClient;

// ---------------------------------------------------------------------------
// Helper — build ManagerWeeklySummaryBuilder with configurable consent state
// ---------------------------------------------------------------------------

function makeBuilder(
  aliceState: ConsentState,
  aliceMetrics: boolean,
  bobState: ConsentState,
  bobMetrics: boolean,
  ccsRows = makeCcsRows(),
): ManagerWeeklySummaryBuilder {
  const consentRepo = makeConsentRepo(aliceState, aliceMetrics, bobState, bobMetrics);
  const guard       = new ConsentGuard(consentRepo);
  return new ManagerWeeklySummaryBuilder(
    fakeTeamAggRepo,
    fakeProjectAggRepo,
    makeCcsRepo(ccsRows),
    fakeMembershipsRepo,
    guard,
    fakeProjectsRepo,
    fakeDb,
  );
}

// ---------------------------------------------------------------------------
// Test matrix
// ---------------------------------------------------------------------------

describe('Module 6.2 consent matrix — weekly_manager_top_contributor', () => {
  it('individual_consent + metrics_consent → full disclosure', async () => {
    const builder = makeBuilder('individual_consent', true, 'individual_consent', true);
    const sections = await builder.build(WS_ID, WS_CTX, WEEK, DIGEST, 'growth');
    const top = sections.topContributor!;
    expect(top.consentGranted).toBe(true);
    expect(top.developerLabel).toBe('Alice');          // real name, top CCS = 90
    expect(top.score).toBe(90);
    expect(top.scoreBand).toBe('high');
    expect(top.noEligibleContributor).toBe(false);
  });

  it('accepted_no_consent → aggregate_only → redacted', async () => {
    const builder = makeBuilder('accepted_no_consent', false, 'individual_consent', true);
    // Alice (highest scorer) has no consent → redacted
    const sections = await builder.build(WS_ID, WS_CTX, WEEK, DIGEST, 'growth');
    const top = sections.topContributor!;
    expect(top.consentGranted).toBe(false);
    expect(top.developerLabel).toContain('name redacted');
    expect(top.score).toBeNull();
    // scoreBand still surfaces qualitative signal
    expect(top.scoreBand).toBe('high');
  });

  it('not_invited → blocked → redacted', async () => {
    const builder = makeBuilder('not_invited', false, 'individual_consent', true);
    const sections = await builder.build(WS_ID, WS_CTX, WEEK, DIGEST, 'growth');
    const top = sections.topContributor!;
    expect(top.consentGranted).toBe(false);
    expect(top.score).toBeNull();
    expect(top.developerLabel).toContain('name redacted');
  });

  it('pending → blocked → redacted', async () => {
    const builder = makeBuilder('pending', false, 'individual_consent', true);
    const sections = await builder.build(WS_ID, WS_CTX, WEEK, DIGEST, 'growth');
    expect(sections.topContributor!.consentGranted).toBe(false);
    expect(sections.topContributor!.score).toBeNull();
  });

  it('paused → blocked → redacted', async () => {
    const builder = makeBuilder('paused', false, 'individual_consent', true);
    const sections = await builder.build(WS_ID, WS_CTX, WEEK, DIGEST, 'growth');
    expect(sections.topContributor!.consentGranted).toBe(false);
    expect(sections.topContributor!.score).toBeNull();
  });

  it('individual_consent but metrics_consent=false → aggregate_only → redacted', async () => {
    const builder = makeBuilder('individual_consent', false, 'individual_consent', true);
    // Alice has ai_narrative consent but NOT metrics — must still redact
    const sections = await builder.build(WS_ID, WS_CTX, WEEK, DIGEST, 'growth');
    expect(sections.topContributor!.consentGranted).toBe(false);
    expect(sections.topContributor!.score).toBeNull();
  });

  it('Free plan → topContributor is null (plan gating)', async () => {
    const builder = makeBuilder('individual_consent', true, 'individual_consent', true);
    const sections = await builder.build(WS_ID, WS_CTX, WEEK, DIGEST, 'free');
    expect(sections.topContributor).toBeNull();
  });

  it('Starter plan → topContributor present', async () => {
    const builder = makeBuilder('individual_consent', true, 'individual_consent', true);
    const sections = await builder.build(WS_ID, WS_CTX, WEEK, DIGEST, 'starter');
    expect(sections.topContributor).not.toBeNull();
  });

  it('pseudonymise=true → label is pseudonym not real name', async () => {
    const builder = makeBuilder('individual_consent', true, 'individual_consent', true);
    const sections = await builder.build(WS_ID, { timezone: 'UTC', pseudonymise: true }, WEEK, DIGEST, 'growth');
    const top = sections.topContributor!;
    expect(top.consentGranted).toBe(true);
    // Pseudonym: member_<first 8 chars of membership_id>
    expect(top.developerLabel).toMatch(/^member_[a-z0-9]{8}$/);
    expect(top.developerLabel).not.toBe('Alice');
  });

  it('no eligible contributors (empty CCS rows) → noEligibleContributor=true', async () => {
    const builder = makeBuilder('individual_consent', true, 'individual_consent', true, []);
    const sections = await builder.build(WS_ID, WS_CTX, WEEK, DIGEST, 'growth');
    expect(sections.topContributor!.noEligibleContributor).toBe(true);
    expect(sections.topContributor!.developerLabel).toBeNull();
    expect(sections.topContributor!.score).toBeNull();
  });
});

describe('Module 6.2 consent matrix — weekly_manager_most_improved', () => {
  it('individual_consent + metrics_consent → full disclosure', async () => {
    const builder = makeBuilder('individual_consent', true, 'individual_consent', true);
    const sections = await builder.build(WS_ID, WS_CTX, WEEK, DIGEST, 'growth');
    const imp = sections.mostImproved!;
    expect(imp.consentGranted).toBe(true);
    expect(imp.developerLabel).toBe('Bob');   // Bob has trend_7d = 12 (highest positive delta)
    expect(imp.scoreDelta).toBe(12);
    expect(imp.noEligibleContributor).toBe(false);
  });

  it('accepted_no_consent → aggregate_only → redacted', async () => {
    const builder = makeBuilder('individual_consent', true, 'accepted_no_consent', false);
    // Bob (most improved) has no consent → redacted
    const sections = await builder.build(WS_ID, WS_CTX, WEEK, DIGEST, 'growth');
    const imp = sections.mostImproved!;
    expect(imp.consentGranted).toBe(false);
    expect(imp.developerLabel).toContain('name redacted');
    expect(imp.scoreDelta).toBeNull();
  });

  it('not_invited → blocked → redacted', async () => {
    const builder = makeBuilder('individual_consent', true, 'not_invited', false);
    const sections = await builder.build(WS_ID, WS_CTX, WEEK, DIGEST, 'growth');
    expect(sections.mostImproved!.consentGranted).toBe(false);
    expect(sections.mostImproved!.scoreDelta).toBeNull();
  });

  it('pending → blocked → redacted', async () => {
    const builder = makeBuilder('individual_consent', true, 'pending', false);
    const sections = await builder.build(WS_ID, WS_CTX, WEEK, DIGEST, 'growth');
    expect(sections.mostImproved!.consentGranted).toBe(false);
  });

  it('paused → blocked → redacted', async () => {
    const builder = makeBuilder('individual_consent', true, 'paused', false);
    const sections = await builder.build(WS_ID, WS_CTX, WEEK, DIGEST, 'growth');
    expect(sections.mostImproved!.consentGranted).toBe(false);
    expect(sections.mostImproved!.scoreDelta).toBeNull();
  });

  it('individual_consent but metrics_consent=false → aggregate_only → redacted', async () => {
    const builder = makeBuilder('individual_consent', true, 'individual_consent', false);
    const sections = await builder.build(WS_ID, WS_CTX, WEEK, DIGEST, 'growth');
    expect(sections.mostImproved!.consentGranted).toBe(false);
    expect(sections.mostImproved!.scoreDelta).toBeNull();
  });

  it('Free plan → mostImproved is null (plan gating)', async () => {
    const builder = makeBuilder('individual_consent', true, 'individual_consent', true);
    const sections = await builder.build(WS_ID, WS_CTX, WEEK, DIGEST, 'free');
    expect(sections.mostImproved).toBeNull();
  });

  it('no developer with positive trend_7d → noEligibleContributor=true', async () => {
    const noTrendRows = makeCcsRows().map(r => ({ ...r, trend_7d: -2 }));
    const builder = makeBuilder('individual_consent', true, 'individual_consent', true, noTrendRows);
    const sections = await builder.build(WS_ID, WS_CTX, WEEK, DIGEST, 'growth');
    expect(sections.mostImproved!.noEligibleContributor).toBe(true);
    expect(sections.mostImproved!.developerLabel).toBeNull();
  });

  it('pseudonymise=true → label is pseudonym not real name', async () => {
    const builder = makeBuilder('individual_consent', true, 'individual_consent', true);
    const sections = await builder.build(WS_ID, { timezone: 'UTC', pseudonymise: true }, WEEK, DIGEST, 'growth');
    expect(sections.mostImproved!.consentGranted).toBe(true);
    expect(sections.mostImproved!.developerLabel).toMatch(/^member_[a-z0-9]{8}$/);
  });
});

describe('Module 6.2 — non-consent-gated sections are never null', () => {
  it('velocity section always present regardless of plan and consent', async () => {
    for (const plan of ['free', 'starter', 'growth'] as const) {
      const builder = makeBuilder('not_invited', false, 'not_invited', false);
      const sections = await builder.build(WS_ID, WS_CTX, WEEK, DIGEST, plan);
      expect(sections.velocity).toBeDefined();
      expect(sections.wowChart).toBeDefined();
      expect(sections.wowChart.current).toBeInstanceOf(Array);
      expect(sections.wowChart.prior).toBeInstanceOf(Array);
    }
  });

  it('project_momentum is null on Free and Starter, present on Growth', async () => {
    const builder = makeBuilder('individual_consent', true, 'individual_consent', true);
    const free    = await builder.build(WS_ID, WS_CTX, WEEK, DIGEST, 'free');
    const starter = await builder.build(WS_ID, WS_CTX, WEEK, DIGEST, 'starter');
    const growth  = await builder.build(WS_ID, WS_CTX, WEEK, DIGEST, 'growth');
    expect(free.projectMomentum).toBeNull();
    expect(starter.projectMomentum).toBeNull();
    expect(growth.projectMomentum).toBeDefined();
    expect(growth.projectMomentum!.accelerated).toBeInstanceOf(Array);
    expect(growth.projectMomentum!.slowed).toBeInstanceOf(Array);
  });

  it('pr_health is null on Free, present on Starter and Growth', async () => {
    const builder = makeBuilder('individual_consent', true, 'individual_consent', true);
    const free    = await builder.build(WS_ID, WS_CTX, WEEK, DIGEST, 'free');
    const starter = await builder.build(WS_ID, WS_CTX, WEEK, DIGEST, 'starter');
    const growth  = await builder.build(WS_ID, WS_CTX, WEEK, DIGEST, 'growth');
    expect(free.prHealth).toBeNull();
    expect(starter.prHealth).toBeDefined();
    expect(growth.prHealth).toBeDefined();
  });
});
