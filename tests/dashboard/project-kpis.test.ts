/**
 * project-kpis.test.ts
 * PRD §7.4 — Project KPI Dashboard tests.
 *
 * Covers:
 *   1. RBAC gate: developer role → 403; manager and admin → pass
 *   2. ProjectKpiQuerySchema Zod validation: to < from, > 365 days, invalid UUID
 *   3. Consent projection: 'full' contributor appears named; others roll into "Other"
 *   4. non_consented_contributor_count is accurate
 *   5. inactive_days_count counts zero-commit days only
 *   6. Intent distribution normalisation: closed-key set, zero-fill missing
 *   7. open_pr_aging_list: author_name null for non-consented authors
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { Request, Response, NextFunction } from 'express';
import { ProjectKpisController }  from '../../src/modules/dashboard/project-kpis.controller.js';
import { ProjectKpisService }     from '../../src/modules/dashboard/project-kpis.service.js';
import { ProjectKpiQuerySchema }  from '../../src/modules/dashboard/project-kpis.schemas.js';
import type { ProjectKpisServiceDeps } from '../../src/modules/dashboard/project-kpis.service.js';
import type { ProjectKpisRepository }  from '../../src/modules/dashboard/project-kpis.repository.js';
import type { WorkspaceId, MembershipId } from '../../src/shared/types/branded.js';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const WS_ID    = 'ws-0000-0000-0000-000000000001' as WorkspaceId;
const PROJ_ID  = 'proj-0000-0000-0000-000000000001';
const FROM     = '2026-06-01';
const TO       = '2026-06-18';

const MID_CONSENTED     = 'mid-0000-0000-0000-000000000001' as MembershipId;
const MID_NON_CONSENTED = 'mid-0000-0000-0000-000000000002' as MembershipId;

function makeReq(overrides: Record<string, unknown> = {}): Request {
  return {
    params: { workspaceId: WS_ID, projectId: PROJ_ID },
    query:  { from: FROM, to: TO },
    membershipRole:  'manager',
    membershipId:    MID_CONSENTED,
    userId:          'user-001',
    ...overrides,
  } as unknown as Request;
}

function makeRes(): { res: Response; statusCode: () => number; body: () => unknown } {
  let code = 0;
  let body: unknown;
  const res = {
    status: vi.fn().mockImplementation((c: number) => { code = c; return res; }),
    json:   vi.fn().mockImplementation((b: unknown) => { body = b; }),
  } as unknown as Response;
  return { res, statusCode: () => code, body: () => body };
}

function makeNext(): NextFunction {
  return vi.fn() as unknown as NextFunction;
}

// Minimal repo stub that returns safe defaults for all methods
function makeRepo(overrides: Partial<ProjectKpisRepository> = {}): ProjectKpisRepository {
  return {
    selectCommitVelocity:      vi.fn().mockResolvedValue([]),
    selectContributorActivity: vi.fn().mockResolvedValue([]),
    selectPrCycleTimeTrend:    vi.fn().mockResolvedValue([]),
    selectOpenPrs:             vi.fn().mockResolvedValue([]),
    selectLinesByContributor:  vi.fn().mockResolvedValue([]),
    selectCcsAggregate:        vi.fn().mockResolvedValue({ project_ccs_average: null, eligible_developer_count: 0 }),
    selectInactiveDays:        vi.fn().mockResolvedValue({ inactive_days_count: 0 }),
    selectFileHeatmap:         vi.fn().mockResolvedValue({ file_heatmap: {} }),
    selectIntentRollup:        vi.fn().mockResolvedValue({ intent_distribution: {} }),
    selectProjectMembers:      vi.fn().mockResolvedValue([]),
    selectMemberNames:         vi.fn().mockResolvedValue([]),
    ...overrides,
  } as unknown as ProjectKpisRepository;
}

function makeConsentGuard(
  decisions: Map<MembershipId, 'full' | 'aggregate_only' | 'blocked'>,
) {
  return {
    buildDecisionMap: vi.fn().mockResolvedValue(decisions),
  };
}

function makeRedis() {
  const store = new Map<string, string>();
  return {
    set:  vi.fn().mockResolvedValue('OK'),
    get:  vi.fn().mockImplementation(async (k: string) => store.get(k) ?? null),
    del:  vi.fn().mockImplementation(async (...keys: string[]) => {
      let count = 0;
      for (const k of keys) {
        if (store.delete(k)) count++;
      }
      return count;
    }),
    // getOrSet calls SET NX PX
    call: vi.fn(),
  } as unknown as import('ioredis').Redis;
}

function makeDb() {
  // computeConsentFingerprint queries workspace_memberships
  return {
    query: vi.fn().mockResolvedValue({ rows: [] }),
  } as unknown as import('pg').Pool;
}

function makeDeps(
  repoOverrides: Partial<ProjectKpisRepository> = {},
  decisions: Map<MembershipId, 'full' | 'aggregate_only' | 'blocked'> = new Map(),
): ProjectKpisServiceDeps {
  return {
    repo:         makeRepo(repoOverrides),
    redis:        makeRedis(),
    db:           makeDb(),
    consentGuard: makeConsentGuard(decisions) as any,
  };
}

// ---------------------------------------------------------------------------
// 1. ProjectKpiQuerySchema — Zod validation
// ---------------------------------------------------------------------------

describe('ProjectKpiQuerySchema', () => {
  it('accepts valid from/to', () => {
    const r = ProjectKpiQuerySchema.safeParse({ from: '2026-06-01', to: '2026-06-18' });
    expect(r.success).toBe(true);
  });

  it('rejects to < from', () => {
    const r = ProjectKpiQuerySchema.safeParse({ from: '2026-06-18', to: '2026-06-01' });
    expect(r.success).toBe(false);
    expect(r.error?.issues[0]?.message).toMatch(/to.*must.*from|from.*to/i);
  });

  it('rejects range > 365 days', () => {
    const r = ProjectKpiQuerySchema.safeParse({ from: '2025-01-01', to: '2026-06-18' });
    expect(r.success).toBe(false);
    expect(r.error?.issues[0]?.message).toMatch(/365/);
  });

  it('rejects malformed date', () => {
    const r = ProjectKpiQuerySchema.safeParse({ from: 'not-a-date', to: '2026-06-18' });
    expect(r.success).toBe(false);
  });

  it('rejects missing from', () => {
    const r = ProjectKpiQuerySchema.safeParse({ to: '2026-06-18' });
    expect(r.success).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// 2. RBAC gate
// ---------------------------------------------------------------------------

describe('ProjectKpisController RBAC', () => {
  let deps: ProjectKpisServiceDeps;
  let svc:  ProjectKpisService;
  let ctrl: ProjectKpisController;

  beforeEach(() => {
    deps = makeDeps();
    svc  = new ProjectKpisService(deps);
    ctrl = new ProjectKpisController(svc);
    vi.spyOn(svc, 'getProjectKpis').mockResolvedValue({} as any);
  });

  it('passes for manager role', async () => {
    const req = makeReq({ membershipRole: 'manager' });
    const { res, statusCode } = makeRes();
    const nxt = makeNext();
    await ctrl.getProjectKpis(req, res, nxt);
    expect(nxt).not.toHaveBeenCalled();
    expect(statusCode()).toBe(200);
  });

  it('passes for admin role', async () => {
    const req = makeReq({ membershipRole: 'admin' });
    const { res, statusCode } = makeRes();
    const nxt = makeNext();
    await ctrl.getProjectKpis(req, res, nxt);
    expect(nxt).not.toHaveBeenCalled();
    expect(statusCode()).toBe(200);
  });

  it('blocks developer role with 403 error', async () => {
    const req = makeReq({ membershipRole: 'developer' });
    const { res } = makeRes();
    const nxt = makeNext();
    await ctrl.getProjectKpis(req, res, nxt);
    expect(nxt).toHaveBeenCalledOnce();
    const err = (nxt as any).mock.calls[0][0];
    expect(err.statusCode ?? err.status).toBe(403);
  });

  it('blocks missing role with 403 error', async () => {
    const req = makeReq({ membershipRole: undefined });
    const { res } = makeRes();
    const nxt = makeNext();
    await ctrl.getProjectKpis(req, res, nxt);
    expect(nxt).toHaveBeenCalledOnce();
    const err = (nxt as any).mock.calls[0][0];
    expect(err.statusCode ?? err.status).toBe(403);
  });
});

// ---------------------------------------------------------------------------
// 3. Consent projection — contributor_activity_chart
// ---------------------------------------------------------------------------

describe('contributor_activity_chart consent projection', () => {
  it('consented contributor appears in named_stacks', async () => {
    const decisions = new Map<MembershipId, 'full' | 'aggregate_only' | 'blocked'>([
      [MID_CONSENTED, 'full'],
    ]);
    const repo = makeRepo({
      selectProjectMembers: vi.fn().mockResolvedValue([
        { membership_id: MID_CONSENTED },
      ]),
      selectContributorActivity: vi.fn().mockResolvedValue([
        { membership_id: MID_CONSENTED, date: '2026-06-01', commit_count: 4, lines_changed: 100 },
      ]),
      selectMemberNames: vi.fn().mockResolvedValue([
        { membership_id: MID_CONSENTED, full_name: 'Priya Shah' },
      ]),
    });

    const svc = new ProjectKpisService({
      repo,
      redis: makeRedis(),
      db:    makeDb(),
      consentGuard: makeConsentGuard(decisions) as any,
    });

    // Bypass cache: stub getOrSet to call compute directly
    const viewer = { membershipId: MID_CONSENTED, userId: 'u1', role: 'manager' as const, workspaceId: WS_ID };
    vi.spyOn(svc as any, 'getProjectKpis').mockImplementation(
      async () => (svc as any)._compute(viewer, WS_ID, PROJ_ID, FROM, TO),
    );

    const result = await (svc as any)._compute(viewer, WS_ID, PROJ_ID, FROM, TO);
    const day = result.contributor_activity_chart.find((d: any) => d.date === '2026-06-01');
    expect(day).toBeDefined();
    expect(day.named_stacks).toHaveLength(1);
    expect(day.named_stacks[0].developer_name).toBe('Priya Shah');
    expect(day.named_stacks[0].commit_count).toBe(4);
    expect(day.other_count).toBe(0);
  });

  it('non-consented contributor rolls into other_count', async () => {
    const decisions = new Map<MembershipId, 'full' | 'aggregate_only' | 'blocked'>([
      [MID_NON_CONSENTED, 'aggregate_only'],
    ]);
    const repo = makeRepo({
      selectProjectMembers: vi.fn().mockResolvedValue([
        { membership_id: MID_NON_CONSENTED },
      ]),
      selectContributorActivity: vi.fn().mockResolvedValue([
        { membership_id: MID_NON_CONSENTED, date: '2026-06-01', commit_count: 3, lines_changed: 50 },
      ]),
      selectMemberNames: vi.fn().mockResolvedValue([]),
    });

    const svc = new ProjectKpisService({
      repo,
      redis: makeRedis(),
      db:    makeDb(),
      consentGuard: makeConsentGuard(decisions) as any,
    });

    const viewer = { membershipId: MID_CONSENTED, userId: 'u1', role: 'manager' as const, workspaceId: WS_ID };
    const result = await (svc as any)._compute(viewer, WS_ID, PROJ_ID, FROM, TO);
    const day = result.contributor_activity_chart.find((d: any) => d.date === '2026-06-01');
    expect(day.named_stacks).toHaveLength(0);
    expect(day.other_count).toBe(3);
  });

  it('blocked contributor also rolls into other_count', async () => {
    const decisions = new Map<MembershipId, 'full' | 'aggregate_only' | 'blocked'>([
      [MID_NON_CONSENTED, 'blocked'],
    ]);
    const repo = makeRepo({
      selectProjectMembers: vi.fn().mockResolvedValue([
        { membership_id: MID_NON_CONSENTED },
      ]),
      selectContributorActivity: vi.fn().mockResolvedValue([
        { membership_id: MID_NON_CONSENTED, date: '2026-06-01', commit_count: 2, lines_changed: 30 },
      ]),
      selectMemberNames: vi.fn().mockResolvedValue([]),
    });

    const svc = new ProjectKpisService({
      repo,
      redis: makeRedis(),
      db:    makeDb(),
      consentGuard: makeConsentGuard(decisions) as any,
    });

    const viewer = { membershipId: MID_CONSENTED, userId: 'u1', role: 'manager' as const, workspaceId: WS_ID };
    const result = await (svc as any)._compute(viewer, WS_ID, PROJ_ID, FROM, TO);
    const day = result.contributor_activity_chart.find((d: any) => d.date === '2026-06-01');
    expect(day.named_stacks).toHaveLength(0);
    expect(day.other_count).toBe(2);
  });
});

// ---------------------------------------------------------------------------
// 4. non_consented_contributor_count
// ---------------------------------------------------------------------------

describe('non_consented_contributor_count', () => {
  async function runCompute(
    members: MembershipId[],
    decisions: Map<MembershipId, 'full' | 'aggregate_only' | 'blocked'>,
  ) {
    const repo = makeRepo({
      selectProjectMembers: vi.fn().mockResolvedValue(
        members.map((m) => ({ membership_id: m })),
      ),
      selectMemberNames: vi.fn().mockResolvedValue(
        members
          .filter((m) => decisions.get(m) === 'full')
          .map((m) => ({ membership_id: m, full_name: `Dev ${m}` })),
      ),
    });
    const svc = new ProjectKpisService({
      repo, redis: makeRedis(), db: makeDb(),
      consentGuard: makeConsentGuard(decisions) as any,
    });
    const viewer = { membershipId: MID_CONSENTED, userId: 'u1', role: 'manager' as const, workspaceId: WS_ID };
    return (svc as any)._compute(viewer, WS_ID, PROJ_ID, FROM, TO);
  }

  it('is 0 when all contributors are consented', async () => {
    const decisions = new Map<MembershipId, 'full'>([
      [MID_CONSENTED, 'full'],
    ]);
    const result = await runCompute([MID_CONSENTED], decisions);
    expect(result.non_consented_contributor_count).toBe(0);
  });

  it('is 1 when one of two contributors is non-consented', async () => {
    const decisions = new Map<MembershipId, 'full' | 'aggregate_only'>([
      [MID_CONSENTED,     'full'],
      [MID_NON_CONSENTED, 'aggregate_only'],
    ]);
    const result = await runCompute([MID_CONSENTED, MID_NON_CONSENTED], decisions);
    expect(result.non_consented_contributor_count).toBe(1);
  });

  it('is 2 when both contributors are non-consented', async () => {
    const decisions = new Map<MembershipId, 'aggregate_only'>([
      [MID_CONSENTED,     'aggregate_only'],
      [MID_NON_CONSENTED, 'aggregate_only'],
    ]);
    const result = await runCompute([MID_CONSENTED, MID_NON_CONSENTED], decisions);
    expect(result.non_consented_contributor_count).toBe(2);
  });
});

// ---------------------------------------------------------------------------
// 5. inactive_days_count
// ---------------------------------------------------------------------------

describe('inactive_days_count', () => {
  it('returns value from repository selectInactiveDays', async () => {
    const repo = makeRepo({
      selectInactiveDays: vi.fn().mockResolvedValue({ inactive_days_count: 5 }),
    });
    const svc = new ProjectKpisService({
      repo, redis: makeRedis(), db: makeDb(),
      consentGuard: makeConsentGuard(new Map()) as any,
    });
    const viewer = { membershipId: MID_CONSENTED, userId: 'u1', role: 'manager' as const, workspaceId: WS_ID };
    const result = await (svc as any)._compute(viewer, WS_ID, PROJ_ID, FROM, TO);
    expect(result.inactive_days_count).toBe(5);
  });

  it('is 0 when repository returns 0', async () => {
    const svc = new ProjectKpisService(makeDeps());
    const viewer = { membershipId: MID_CONSENTED, userId: 'u1', role: 'manager' as const, workspaceId: WS_ID };
    const result = await (svc as any)._compute(viewer, WS_ID, PROJ_ID, FROM, TO);
    expect(result.inactive_days_count).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// 6. Intent distribution normalisation
// ---------------------------------------------------------------------------

describe('commit_intent_distribution normalisation', () => {
  async function runIntentCompute(raw: Record<string, string>) {
    const repo = makeRepo({
      selectIntentRollup: vi.fn().mockResolvedValue({ intent_distribution: raw }),
    });
    const svc = new ProjectKpisService({
      repo, redis: makeRedis(), db: makeDb(),
      consentGuard: makeConsentGuard(new Map()) as any,
    });
    const viewer = { membershipId: MID_CONSENTED, userId: 'u1', role: 'manager' as const, workspaceId: WS_ID };
    return (svc as any)._compute(viewer, WS_ID, PROJ_ID, FROM, TO);
  }

  it('maps all known keys correctly', async () => {
    const result = await runIntentCompute({
      feature: '60', bugfix: '20', refactor: '15', test: '10', docs: '5', chore: '3', unclassified: '12',
    });
    expect(result.commit_intent_distribution).toEqual({
      feature: 60, bugfix: 20, refactor: 15, test: 10, docs: 5, chore: 3, unclassified: 12,
    });
  });

  it('zero-fills missing keys', async () => {
    const result = await runIntentCompute({ feature: '30' });
    const dist = result.commit_intent_distribution;
    expect(dist.bugfix).toBe(0);
    expect(dist.refactor).toBe(0);
    expect(dist.test).toBe(0);
    expect(dist.docs).toBe(0);
    expect(dist.chore).toBe(0);
    expect(dist.unclassified).toBe(0);
    expect(dist.feature).toBe(30);
  });

  it('ignores unknown keys', async () => {
    const result = await runIntentCompute({ feature: '5', unknown_category: '99' });
    expect((result.commit_intent_distribution as any)['unknown_category']).toBeUndefined();
  });

  it('handles empty JSONB gracefully', async () => {
    const result = await runIntentCompute({});
    const dist = result.commit_intent_distribution;
    expect(dist.feature).toBe(0);
    expect(dist.unclassified).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// 7. open_pr_aging_list — author_name redaction
// ---------------------------------------------------------------------------

describe('open_pr_aging_list author_name consent redaction', () => {
  function makePrRow(authorId: MembershipId | null) {
    return {
      id:                   'pr-001',
      title:                'Fix login bug',
      repository_id:        'repo-001',
      author_membership_id: authorId,
      opened_at:            new Date('2026-06-10T09:00:00Z'),
      age_days:             8.2,
    };
  }

  async function runPrCompute(
    prRows: ReturnType<typeof makePrRow>[],
    decisions: Map<MembershipId, 'full' | 'aggregate_only' | 'blocked'>,
    nameRows: Array<{ membership_id: MembershipId; full_name: string }>,
  ) {
    const repo = makeRepo({
      selectOpenPrs:             vi.fn().mockResolvedValue(prRows),
      selectProjectMembers:      vi.fn().mockResolvedValue(
        [...decisions.keys()].map((m) => ({ membership_id: m })),
      ),
      selectMemberNames:         vi.fn().mockResolvedValue(nameRows),
    });
    const svc = new ProjectKpisService({
      repo, redis: makeRedis(), db: makeDb(),
      consentGuard: makeConsentGuard(decisions) as any,
    });
    const viewer = { membershipId: MID_CONSENTED, userId: 'u1', role: 'manager' as const, workspaceId: WS_ID };
    return (svc as any)._compute(viewer, WS_ID, PROJ_ID, FROM, TO);
  }

  it('shows author_name when author has full consent', async () => {
    const decisions = new Map<MembershipId, 'full'>([[MID_CONSENTED, 'full']]);
    const nameRows  = [{ membership_id: MID_CONSENTED, full_name: 'Priya Shah' }];
    const result = await runPrCompute([makePrRow(MID_CONSENTED)], decisions, nameRows);
    expect(result.open_pr_aging_list[0].author_name).toBe('Priya Shah');
  });

  it('redacts author_name (null) when author has aggregate_only consent', async () => {
    const decisions = new Map<MembershipId, 'aggregate_only'>([[MID_NON_CONSENTED, 'aggregate_only']]);
    const result = await runPrCompute([makePrRow(MID_NON_CONSENTED)], decisions, []);
    expect(result.open_pr_aging_list[0].author_name).toBeNull();
  });

  it('redacts author_name (null) when author has blocked consent', async () => {
    const decisions = new Map<MembershipId, 'blocked'>([[MID_NON_CONSENTED, 'blocked']]);
    const result = await runPrCompute([makePrRow(MID_NON_CONSENTED)], decisions, []);
    expect(result.open_pr_aging_list[0].author_name).toBeNull();
  });

  it('redacts author_name (null) when author_membership_id is null', async () => {
    const result = await runPrCompute([makePrRow(null)], new Map(), []);
    expect(result.open_pr_aging_list[0].author_name).toBeNull();
  });

  it('rounds age_days to 1 decimal place', async () => {
    const decisions = new Map<MembershipId, 'full'>([[MID_CONSENTED, 'full']]);
    const row = { ...makePrRow(MID_CONSENTED), age_days: 8.267 };
    const result = await runPrCompute([row], decisions, [
      { membership_id: MID_CONSENTED, full_name: 'Dev' },
    ]);
    expect(result.open_pr_aging_list[0].age_days).toBe(8.3);
  });
});

// ---------------------------------------------------------------------------
// 8. lines_changed_by_contributor — consent projection
// ---------------------------------------------------------------------------

describe('lines_changed_by_contributor consent projection', () => {
  function makeLinesRow(mid: MembershipId, lines: number) {
    return { membership_id: mid, total_lines_changed: String(lines) };
  }

  async function runLinesCompute(
    linesRows: ReturnType<typeof makeLinesRow>[],
    decisions: Map<MembershipId, 'full' | 'aggregate_only' | 'blocked'>,
    nameRows: Array<{ membership_id: MembershipId; full_name: string }>,
  ) {
    const repo = makeRepo({
      selectLinesByContributor: vi.fn().mockResolvedValue(linesRows),
      selectProjectMembers:     vi.fn().mockResolvedValue(
        [...decisions.keys()].map((m) => ({ membership_id: m })),
      ),
      selectMemberNames: vi.fn().mockResolvedValue(nameRows),
    });
    const svc = new ProjectKpisService({
      repo, redis: makeRedis(), db: makeDb(),
      consentGuard: makeConsentGuard(decisions) as any,
    });
    const viewer = { membershipId: MID_CONSENTED, userId: 'u1', role: 'manager' as const, workspaceId: WS_ID };
    return (svc as any)._compute(viewer, WS_ID, PROJ_ID, FROM, TO);
  }

  it('consented contributor appears in named array', async () => {
    const decisions = new Map<MembershipId, 'full'>([[MID_CONSENTED, 'full']]);
    const result = await runLinesCompute(
      [makeLinesRow(MID_CONSENTED, 820)],
      decisions,
      [{ membership_id: MID_CONSENTED, full_name: 'Priya Shah' }],
    );
    expect(result.lines_changed_by_contributor.named).toHaveLength(1);
    expect(result.lines_changed_by_contributor.named[0].developer_name).toBe('Priya Shah');
    expect(result.lines_changed_by_contributor.named[0].total_lines_changed).toBe(820);
    expect(result.lines_changed_by_contributor.other_lines_changed).toBe(0);
    expect(result.lines_changed_by_contributor.non_consented_count).toBe(0);
  });

  it('non-consented contributor rolled into other', async () => {
    const decisions = new Map<MembershipId, 'aggregate_only'>([[MID_NON_CONSENTED, 'aggregate_only']]);
    const result = await runLinesCompute(
      [makeLinesRow(MID_NON_CONSENTED, 410)],
      decisions,
      [],
    );
    expect(result.lines_changed_by_contributor.named).toHaveLength(0);
    expect(result.lines_changed_by_contributor.other_lines_changed).toBe(410);
    expect(result.lines_changed_by_contributor.non_consented_count).toBe(1);
  });

  it('named list sorted by total_lines_changed descending', async () => {
    const MID_A = 'mid-0000-0000-0000-000000000003' as MembershipId;
    const MID_B = 'mid-0000-0000-0000-000000000004' as MembershipId;
    const decisions = new Map<MembershipId, 'full'>([
      [MID_A, 'full'],
      [MID_B, 'full'],
    ]);
    const result = await runLinesCompute(
      [makeLinesRow(MID_A, 200), makeLinesRow(MID_B, 500)],
      decisions,
      [
        { membership_id: MID_A, full_name: 'Dev A' },
        { membership_id: MID_B, full_name: 'Dev B' },
      ],
    );
    const named = result.lines_changed_by_contributor.named;
    expect(named[0].total_lines_changed).toBeGreaterThan(named[1].total_lines_changed);
  });
});
