/**
 * project-kpis.consent.test.ts
 * PRD §7.4 — Project KPI consent matrix (Rules §4.9.1).
 *
 * Covers contributor_activity_chart and lines_changed_by_contributor, which
 * are the two contributor-level fields in the Project KPI endpoint that require
 * consent projection.
 *
 * Consent state legend (Rules §4.1):
 *   not_invited           → blocked  (no name, counted in non_consented)
 *   pending               → aggregate_only  (no name, counted in non_consented)
 *   accepted_no_consent   → aggregate_only  (no name, counted in non_consented)
 *   individual_consent (metrics=true)  → full  (named, not counted in non_consented)
 *   individual_consent (metrics=false) → aggregate_only  (no name, counted in non_consented)
 *   paused                → blocked  (no name, counted in non_consented)
 *
 * Roles tested:
 *   developer (other contributor) — same projection as manager (no self-exception for other devs)
 *   manager
 *   admin
 *
 * Matrix rows tested per field:
 *   activity_chart  — named_stacks entry vs other_count
 *   lines_breakdown — named[] entry vs other_lines_changed + non_consented_count
 */

import { describe, it, expect, vi } from 'vitest';
import { ConsentGuard }              from '../../src/modules/consent/consent.guard.js';
import { ProjectKpisService }        from '../../src/modules/dashboard/project-kpis.service.js';
import type { ConsentRepository }    from '../../src/modules/consent/consent.repository.js';
import type { ProjectKpisRepository } from '../../src/modules/dashboard/project-kpis.repository.js';
import type {
  MembershipId,
  WorkspaceId,
  ConsentState,
} from '../../src/shared/types/branded.js';

// ---------------------------------------------------------------------------
// Fake ConsentRepository
// ---------------------------------------------------------------------------

type FakeConsentRow = {
  membership_id:        MembershipId;
  workspace_id:         WorkspaceId;
  state:                ConsentState;
  metrics_consent:      boolean;
  ai_narrative_consent: boolean;
};

function makeFakeConsentRepo(rows: FakeConsentRow[]): ConsentRepository {
  return {
    findByMembershipId: async (mid: MembershipId) => {
      const row = rows.find((r) => r.membership_id === mid);
      if (!row) return null;
      return {
        membership_id:        row.membership_id,
        workspace_id:         row.workspace_id,
        state:                row.state,
        metrics_consent:      row.metrics_consent,
        ai_narrative_consent: row.ai_narrative_consent,
        invited_at:           null,
        accepted_at:          null,
        consent_granted_at:   null,
        paused_at:            null,
        pre_pause_state:      null,
      } as unknown as Awaited<ReturnType<ConsentRepository['findByMembershipId']>>;
    },
  } as unknown as ConsentRepository;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const WS_ID  = 'ws-proj-consent-test' as WorkspaceId;
const FROM   = '2026-06-01';
const TO     = '2026-06-18';
const PROJ   = 'proj-consent-test-001';

const MID_SUBJECT  = 'mid-subject-0001' as MembershipId;
const MID_VIEWER   = 'mid-viewer-0001'  as MembershipId;

function consentRow(
  state: ConsentState,
  metricsConsent = true,
): FakeConsentRow {
  return {
    membership_id:        MID_SUBJECT,
    workspace_id:         WS_ID,
    state,
    metrics_consent:      metricsConsent,
    ai_narrative_consent: true,
  };
}

function viewer(role: 'developer' | 'manager' | 'admin') {
  return {
    membershipId: MID_VIEWER,
    userId:       'user-viewer-001',
    role,
    workspaceId:  WS_ID,
  };
}

function makeRepo(): ProjectKpisRepository {
  return {
    selectCommitVelocity:      vi.fn().mockResolvedValue([]),
    selectContributorActivity: vi.fn().mockResolvedValue([
      { membership_id: MID_SUBJECT, date: '2026-06-01', commit_count: 4, lines_changed: 100 },
    ]),
    selectPrCycleTimeTrend:    vi.fn().mockResolvedValue([]),
    selectOpenPrs:             vi.fn().mockResolvedValue([]),
    selectLinesByContributor:  vi.fn().mockResolvedValue([
      { membership_id: MID_SUBJECT, total_lines_changed: '820' },
    ]),
    selectCcsAggregate:        vi.fn().mockResolvedValue({ project_ccs_average: null, eligible_developer_count: 0 }),
    selectInactiveDays:        vi.fn().mockResolvedValue({ inactive_days_count: 0 }),
    selectFileHeatmap:         vi.fn().mockResolvedValue({ file_heatmap: {} }),
    selectIntentRollup:        vi.fn().mockResolvedValue({ intent_distribution: {} }),
    selectProjectMembers:      vi.fn().mockResolvedValue([{ membership_id: MID_SUBJECT }]),
    selectMemberNames:         vi.fn().mockResolvedValue([
      { membership_id: MID_SUBJECT, full_name: 'Dev Subject' },
    ]),
  } as unknown as ProjectKpisRepository;
}

function makeRedis() {
  return {
    set: vi.fn().mockResolvedValue('OK'),
    get: vi.fn().mockResolvedValue(null),
    del: vi.fn().mockResolvedValue(1),
  } as unknown as import('ioredis').Redis;
}

function makeDb() {
  return {
    query: vi.fn().mockResolvedValue({ rows: [] }),
  } as unknown as import('pg').Pool;
}

async function runWithConsentState(
  state: ConsentState,
  role: 'developer' | 'manager' | 'admin',
  metricsConsent = true,
) {
  const consentRepoRow = consentRow(state, metricsConsent);
  const consentRepo    = makeFakeConsentRepo([consentRepoRow]);
  const guard          = new ConsentGuard(consentRepo);
  const repo           = makeRepo();

  const svc = new ProjectKpisService({
    repo,
    redis:        makeRedis(),
    db:           makeDb(),
    consentGuard: guard,
  });

  const v = viewer(role);
  return (svc as any)._compute(v, WS_ID, PROJ, FROM, TO);
}

// ---------------------------------------------------------------------------
// contributor_activity_chart — 5-state × 3-role matrix
// ---------------------------------------------------------------------------

describe('contributor_activity_chart — consent state × role matrix', () => {
  const NON_CONSENTED_STATES: Array<[ConsentState, boolean?]> = [
    ['not_invited'],
    ['pending'],
    ['accepted_no_consent'],
    ['individual_consent', false],  // metrics_consent = false
    ['paused'],
  ];

  // All roles should see the same projection for non-consented states
  for (const [state, metricsConsent] of NON_CONSENTED_STATES) {
    const label = metricsConsent === false
      ? `${state} (metrics=false)`
      : state;

    it.each([
      ['developer' as const],
      ['manager'   as const],
      ['admin'     as const],
    ])(`state: ${label}, role=%s → commit rolled into other_count`, async (role) => {
      const result = await runWithConsentState(state, role, metricsConsent);
      const day    = result.contributor_activity_chart.find((d: any) => d.date === '2026-06-01');
      expect(day.named_stacks).toHaveLength(0);
      expect(day.other_count).toBe(4);
    });
  }

  // individual_consent with metrics=true → full → named
  it.each([
    ['developer' as const],
    ['manager'   as const],
    ['admin'     as const],
  ])(
    'state: individual_consent (metrics=true), role=%s → named_stack with developer name',
    async (role) => {
      const result = await runWithConsentState('individual_consent', role, true);
      const day    = result.contributor_activity_chart.find((d: any) => d.date === '2026-06-01');
      expect(day.named_stacks).toHaveLength(1);
      expect(day.named_stacks[0].developer_name).toBe('Dev Subject');
      expect(day.named_stacks[0].commit_count).toBe(4);
      expect(day.other_count).toBe(0);
    },
  );
});

// ---------------------------------------------------------------------------
// lines_changed_by_contributor — 5-state × 3-role matrix
// ---------------------------------------------------------------------------

describe('lines_changed_by_contributor — consent state × role matrix', () => {
  const NON_CONSENTED_STATES: Array<[ConsentState, boolean?]> = [
    ['not_invited'],
    ['pending'],
    ['accepted_no_consent'],
    ['individual_consent', false],
    ['paused'],
  ];

  for (const [state, metricsConsent] of NON_CONSENTED_STATES) {
    const label = metricsConsent === false
      ? `${state} (metrics=false)`
      : state;

    it.each([
      ['developer' as const],
      ['manager'   as const],
      ['admin'     as const],
    ])(
      `state: ${label}, role=%s → lines rolled into other_lines_changed, non_consented_count=1`,
      async (role) => {
        const result = await runWithConsentState(state, role, metricsConsent);
        const lb     = result.lines_changed_by_contributor;
        expect(lb.named).toHaveLength(0);
        expect(lb.other_lines_changed).toBe(820);
        expect(lb.non_consented_count).toBe(1);
      },
    );
  }

  it.each([
    ['developer' as const],
    ['manager'   as const],
    ['admin'     as const],
  ])(
    'state: individual_consent (metrics=true), role=%s → named entry, other=0, non_consented_count=0',
    async (role) => {
      const result = await runWithConsentState('individual_consent', role, true);
      const lb     = result.lines_changed_by_contributor;
      expect(lb.named).toHaveLength(1);
      expect(lb.named[0].developer_name).toBe('Dev Subject');
      expect(lb.named[0].total_lines_changed).toBe(820);
      expect(lb.other_lines_changed).toBe(0);
      expect(lb.non_consented_count).toBe(0);
    },
  );
});

// ---------------------------------------------------------------------------
// non_consented_contributor_count — mirrors contributor_activity_chart decision
// ---------------------------------------------------------------------------

describe('non_consented_contributor_count — top-level envelope field', () => {
  it('is 1 when contributor state=pending', async () => {
    const result = await runWithConsentState('pending', 'manager');
    expect(result.non_consented_contributor_count).toBe(1);
  });

  it('is 0 when contributor has individual_consent (metrics=true)', async () => {
    const result = await runWithConsentState('individual_consent', 'manager', true);
    expect(result.non_consented_contributor_count).toBe(0);
  });

  it('is 1 when contributor is paused', async () => {
    const result = await runWithConsentState('paused', 'admin');
    expect(result.non_consented_contributor_count).toBe(1);
  });
});
