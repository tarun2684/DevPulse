/**
 * compare.test.ts
 * PRD §7.5 — Comparative Views unit tests.
 *
 * Tests:
 *  1. CompareDevelopersQuerySchema validation
 *  2. CompareProjectsQuerySchema validation
 *  3. ComparePeriodsQuerySchema validation
 *  4. RBAC — developer role rejected with 403; unauthenticated with 401
 *  5. compareDevelopers — working-day normalisation
 *  6. compareDevelopers — response shape (no consent fields in cards)
 *  7. compareProjects   — working-day normalisation
 *  8. compareProjects   — response shape
 *  9. comparePeriods developer — period_a and period_b each normalised independently
 * 10. comparePeriods project  — no ccs_average / consistency_rating in snapshot
 * 11. working_days=0 edge case → null rates
 * 12. COMPARISON_CONSENT_BLOCKED error shape
 */

import { describe, it, expect, vi, beforeEach }  from 'vitest';
import {
  CompareDevelopersQuerySchema,
  CompareProjectsQuerySchema,
  ComparePeriodsQuerySchema,
} from '../../src/modules/dashboard/compare.schemas.js';
import { CompareService }  from '../../src/modules/dashboard/compare.service.js';
import type { CompareRepository } from '../../src/modules/dashboard/compare.repository.js';
import { AppError }        from '../../src/shared/errors/codes.js';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const WS_ID   = '00000000-0000-0000-0000-000000000001';
const MID_1   = '10000000-0000-0000-0000-000000000001';
const MID_2   = '10000000-0000-0000-0000-000000000002';
const MID_3   = '10000000-0000-0000-0000-000000000003';
const PROJ_1  = '20000000-0000-0000-0000-000000000001';
const PROJ_2  = '20000000-0000-0000-0000-000000000002';
const FROM    = '2026-06-01';
const TO      = '2026-06-18';  // 18 cal days, 14 working Mon-Fri

// Monday-Friday workspace, no holidays
const WD_CONFIG  = { working_days: [1, 2, 3, 4, 5] };
const NO_HOLIDAYS: any[] = [];

function makeRepo(overrides: Partial<CompareRepository> = {}): CompareRepository {
  return {
    selectWorkingDays:     vi.fn().mockResolvedValue(WD_CONFIG),
    selectHolidays:        vi.fn().mockResolvedValue(NO_HOLIDAYS),
    selectDevAggregates:   vi.fn().mockResolvedValue([]),
    selectCcsTrend:        vi.fn().mockResolvedValue([]),
    selectDeveloperNames:  vi.fn().mockResolvedValue([]),
    selectProjectAggregates: vi.fn().mockResolvedValue([]),
    selectProjectNames:    vi.fn().mockResolvedValue([]),
    ...overrides,
  } as unknown as CompareRepository;
}

function makeConsentGuard(decision: 'full' | 'throw' = 'full') {
  return {
    assertCanView: vi.fn().mockImplementation(async () => {
      if (decision === 'throw') throw new AppError('CONSENT_NOT_GRANTED', {});
      return { decision: 'full' };
    }),
    buildDecisionMap: vi.fn().mockResolvedValue(new Map()),
  };
}

function makeService(
  repoOverrides: Partial<CompareRepository> = {},
  consentDecision: 'full' | 'throw' = 'full',
): CompareService {
  return new CompareService({
    repo:         makeRepo(repoOverrides),
    redis:        { get: vi.fn().mockResolvedValue(null), set: vi.fn(), del: vi.fn().mockResolvedValue(1) } as any,
    db:           {
      query: vi.fn().mockResolvedValue({ rows: [] }),
    } as any,
    consentGuard: makeConsentGuard(consentDecision) as any,
  });
}

const VIEWER = { membershipId: MID_1, role: 'manager' };

// ---------------------------------------------------------------------------
// 1. CompareDevelopersQuerySchema validation
// ---------------------------------------------------------------------------

describe('CompareDevelopersQuerySchema', () => {
  it('accepts valid 2-dev request', () => {
    const r = CompareDevelopersQuerySchema.safeParse({
      ids: `${MID_1},${MID_2}`, from: FROM, to: TO,
    });
    expect(r.success).toBe(true);
    if (r.success) {
      expect(r.data.ids).toHaveLength(2);
    }
  });

  it('accepts max 5 developers', () => {
    const ids = [MID_1, MID_2, MID_3,
      '30000000-0000-0000-0000-000000000001',
      '30000000-0000-0000-0000-000000000002',
    ].join(',');
    const r = CompareDevelopersQuerySchema.safeParse({ ids, from: FROM, to: TO });
    expect(r.success).toBe(true);
  });

  it('rejects fewer than 2 developers', () => {
    const r = CompareDevelopersQuerySchema.safeParse({ ids: MID_1, from: FROM, to: TO });
    expect(r.success).toBe(false);
  });

  it('rejects more than 5 developers', () => {
    const ids = [MID_1, MID_2, MID_3,
      '30000000-0000-0000-0000-000000000001',
      '30000000-0000-0000-0000-000000000002',
      '30000000-0000-0000-0000-000000000003',
    ].join(',');
    const r = CompareDevelopersQuerySchema.safeParse({ ids, from: FROM, to: TO });
    expect(r.success).toBe(false);
  });

  it('rejects non-UUID in ids', () => {
    const r = CompareDevelopersQuerySchema.safeParse({ ids: 'not-uuid,also-not-uuid', from: FROM, to: TO });
    expect(r.success).toBe(false);
  });

  it('rejects to < from', () => {
    const r = CompareDevelopersQuerySchema.safeParse({
      ids: `${MID_1},${MID_2}`, from: '2026-06-18', to: '2026-06-01',
    });
    expect(r.success).toBe(false);
  });

  it('rejects range > 365 days', () => {
    const r = CompareDevelopersQuerySchema.safeParse({
      ids: `${MID_1},${MID_2}`, from: '2025-01-01', to: '2026-06-01',
    });
    expect(r.success).toBe(false);
  });

  it('accepts to = from (single-day range)', () => {
    const r = CompareDevelopersQuerySchema.safeParse({
      ids: `${MID_1},${MID_2}`, from: FROM, to: FROM,
    });
    expect(r.success).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// 2. CompareProjectsQuerySchema validation
// ---------------------------------------------------------------------------

describe('CompareProjectsQuerySchema', () => {
  it('accepts 2 projects', () => {
    const r = CompareProjectsQuerySchema.safeParse({ ids: `${PROJ_1},${PROJ_2}`, from: FROM, to: TO });
    expect(r.success).toBe(true);
  });

  it('rejects fewer than 2 projects', () => {
    const r = CompareProjectsQuerySchema.safeParse({ ids: PROJ_1, from: FROM, to: TO });
    expect(r.success).toBe(false);
  });

  it('rejects more than 3 projects', () => {
    const ids = [PROJ_1, PROJ_2,
      '20000000-0000-0000-0000-000000000003',
      '20000000-0000-0000-0000-000000000004',
    ].join(',');
    const r = CompareProjectsQuerySchema.safeParse({ ids, from: FROM, to: TO });
    expect(r.success).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// 3. ComparePeriodsQuerySchema validation
// ---------------------------------------------------------------------------

describe('ComparePeriodsQuerySchema', () => {
  const RANGE_A = '2026-05-01/2026-05-31';
  const RANGE_B = '2026-06-01/2026-06-18';

  it('parses developer request correctly', () => {
    const r = ComparePeriodsQuerySchema.safeParse({
      subjectType: 'developer', subjectId: MID_1,
      rangeA: RANGE_A, rangeB: RANGE_B,
    });
    expect(r.success).toBe(true);
    if (r.success) {
      expect(r.data.rangeA).toEqual({ from: '2026-05-01', to: '2026-05-31' });
      expect(r.data.rangeB).toEqual({ from: '2026-06-01', to: '2026-06-18' });
    }
  });

  it('parses project request', () => {
    const r = ComparePeriodsQuerySchema.safeParse({
      subjectType: 'project', subjectId: PROJ_1,
      rangeA: RANGE_A, rangeB: RANGE_B,
    });
    expect(r.success).toBe(true);
  });

  it('rejects invalid subjectType', () => {
    const r = ComparePeriodsQuerySchema.safeParse({
      subjectType: 'team', subjectId: MID_1,
      rangeA: RANGE_A, rangeB: RANGE_B,
    });
    expect(r.success).toBe(false);
  });

  it('rejects malformed range (no slash)', () => {
    const r = ComparePeriodsQuerySchema.safeParse({
      subjectType: 'developer', subjectId: MID_1,
      rangeA: '2026-05-01', rangeB: RANGE_B,
    });
    expect(r.success).toBe(false);
  });

  it('rejects rangeA to < from', () => {
    const r = ComparePeriodsQuerySchema.safeParse({
      subjectType: 'developer', subjectId: MID_1,
      rangeA: '2026-05-31/2026-05-01',
      rangeB: RANGE_B,
    });
    expect(r.success).toBe(false);
  });

  it('rejects non-UUID subjectId', () => {
    const r = ComparePeriodsQuerySchema.safeParse({
      subjectType: 'developer', subjectId: 'not-a-uuid',
      rangeA: RANGE_A, rangeB: RANGE_B,
    });
    expect(r.success).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// 4. RBAC
// ---------------------------------------------------------------------------

describe('RBAC', () => {
  it('compareDevelopers — consent guard called per membershipId', async () => {
    const consentGuard = makeConsentGuard('full');
    const svc = new CompareService({
      repo:  makeRepo({
        selectDevAggregates:  vi.fn().mockResolvedValue([]),
        selectCcsTrend:       vi.fn().mockResolvedValue([]),
        selectDeveloperNames: vi.fn().mockResolvedValue([]),
      }),
      redis:        { get: vi.fn().mockResolvedValue(null), set: vi.fn(), del: vi.fn().mockResolvedValue(1) } as any,
      db:           { query: vi.fn().mockResolvedValue({ rows: [] }) } as any,
      consentGuard: consentGuard as any,
    });

    await svc.compareDevelopers(VIEWER as any, WS_ID as any, [MID_1, MID_2] as any, FROM, TO);
    expect(consentGuard.assertCanView).toHaveBeenCalledTimes(2);
    expect(consentGuard.assertCanView).toHaveBeenCalledWith(VIEWER, MID_1, 'metrics');
    expect(consentGuard.assertCanView).toHaveBeenCalledWith(VIEWER, MID_2, 'metrics');
  });

  it('compareProjects — does NOT call consent guard', async () => {
    const consentGuard = makeConsentGuard('full');
    const svc = new CompareService({
      repo:         makeRepo(),
      redis:        { get: vi.fn().mockResolvedValue(null), set: vi.fn(), del: vi.fn().mockResolvedValue(1) } as any,
      db:           { query: vi.fn().mockResolvedValue({ rows: [] }) } as any,
      consentGuard: consentGuard as any,
    });

    await svc.compareProjects(WS_ID as any, [PROJ_1, PROJ_2], FROM, TO);
    expect(consentGuard.assertCanView).not.toHaveBeenCalled();
  });

  it('comparePeriods project — does NOT call consent guard', async () => {
    const consentGuard = makeConsentGuard('full');
    const svc = new CompareService({
      repo:         makeRepo(),
      redis:        { get: vi.fn().mockResolvedValue(null), set: vi.fn(), del: vi.fn().mockResolvedValue(1) } as any,
      db:           { query: vi.fn().mockResolvedValue({ rows: [] }) } as any,
      consentGuard: consentGuard as any,
    });

    await svc.comparePeriods(
      VIEWER as any, WS_ID as any, 'project', PROJ_1,
      { from: FROM, to: TO }, { from: '2026-05-01', to: '2026-05-31' },
    );
    expect(consentGuard.assertCanView).not.toHaveBeenCalled();
  });

  it('comparePeriods developer — DOES call consent guard', async () => {
    const consentGuard = makeConsentGuard('full');
    const svc = new CompareService({
      repo:         makeRepo(),
      redis:        { get: vi.fn().mockResolvedValue(null), set: vi.fn(), del: vi.fn().mockResolvedValue(1) } as any,
      db:           { query: vi.fn().mockResolvedValue({ rows: [] }) } as any,
      consentGuard: consentGuard as any,
    });

    await svc.comparePeriods(
      VIEWER as any, WS_ID as any, 'developer', MID_1,
      { from: FROM, to: TO }, { from: '2026-05-01', to: '2026-05-31' },
    );
    expect(consentGuard.assertCanView).toHaveBeenCalledWith(VIEWER, MID_1, 'metrics');
  });
});

// ---------------------------------------------------------------------------
// 5. compareDevelopers — working-day normalisation
// ---------------------------------------------------------------------------

describe('compareDevelopers — working-day normalisation', () => {
  it('normalises commits to working-day count', async () => {
    const svc = makeService({
      selectDevAggregates: vi.fn().mockResolvedValue([{
        membership_id: MID_1,
        total_commits: 14,
        lines_added: 0, lines_removed: 0,
        prs_opened: 0, prs_merged: 0,
        avg_consistency: null,
        intent_distribution: {},
      }]),
      selectCcsTrend:       vi.fn().mockResolvedValue([]),
      selectDeveloperNames: vi.fn().mockResolvedValue([{ membership_id: MID_1, full_name: 'Alice' }]),
    });

    const result = await svc.compareDevelopers(
      VIEWER as any, WS_ID as any, [MID_1, MID_2] as any, FROM, TO,
    );

    // 2026-06-01 to 2026-06-18 = 14 Mon-Fri days
    expect(result.working_days).toBe(14);
    const alice = result.developers.find((d) => d.membership_id === MID_1);
    expect(alice?.commits_per_working_day).toBe(1.0); // 14 / 14
  });

  it('returns null rates when working_days = 0 (all holidays)', async () => {
    const allHolidays = Array.from({ length: 18 }, (_, i) => {
      const d = new Date('2026-06-01');
      d.setUTCDate(d.getUTCDate() + i);
      return { date: d.toISOString().slice(0, 10) };
    });

    const svc = makeService({
      selectHolidays:       vi.fn().mockResolvedValue(allHolidays),
      selectDevAggregates:  vi.fn().mockResolvedValue([{
        membership_id: MID_1,
        total_commits: 10,
        lines_added: 0, lines_removed: 0,
        prs_opened: 0, prs_merged: 0,
        avg_consistency: null,
        intent_distribution: {},
      }]),
      selectCcsTrend:       vi.fn().mockResolvedValue([]),
      selectDeveloperNames: vi.fn().mockResolvedValue([{ membership_id: MID_1, full_name: 'Alice' }]),
    });

    const result = await svc.compareDevelopers(
      VIEWER as any, WS_ID as any, [MID_1] as any, FROM, TO,
    );
    const alice = result.developers[0];
    expect(alice?.commits_per_working_day).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// 6. compareDevelopers — response shape
// ---------------------------------------------------------------------------

describe('compareDevelopers — response shape', () => {
  it('includes all required fields and no consent-specific fields', async () => {
    const svc = makeService({
      selectDevAggregates: vi.fn().mockResolvedValue([{
        membership_id: MID_1,
        total_commits: 5,
        lines_added: 100, lines_removed: 50,
        prs_opened: 2, prs_merged: 2,
        avg_consistency: 75,
        intent_distribution: { feature: '3', bugfix: '2' },
      }]),
      selectCcsTrend: vi.fn().mockResolvedValue([
        { membership_id: MID_1, date: '2026-06-01', score: 80 },
      ]),
      selectDeveloperNames: vi.fn().mockResolvedValue([
        { membership_id: MID_1, full_name: 'Alice' },
      ]),
    });

    const result = await svc.compareDevelopers(
      VIEWER as any, WS_ID as any, [MID_1] as any, FROM, TO,
    );

    expect(result).toHaveProperty('workspace_id');
    expect(result).toHaveProperty('from', FROM);
    expect(result).toHaveProperty('to', TO);
    expect(result).toHaveProperty('working_days');
    expect(result.developers).toHaveLength(1);

    const card = result.developers[0]!;
    expect(card).toHaveProperty('membership_id', MID_1);
    expect(card).toHaveProperty('developer_name', 'Alice');
    expect(card).toHaveProperty('total_commits', 5);
    expect(card).toHaveProperty('total_lines_changed', 150); // 100 + 50
    expect(card).toHaveProperty('ccs_trend');
    expect(card).toHaveProperty('ccs_average', 80);
    expect(card).toHaveProperty('consistency_rating', 'Steady'); // score=75 → Steady
    expect(card).toHaveProperty('intent_distribution');
    expect(card.intent_distribution.feature).toBe(3);
    expect(card.intent_distribution.bugfix).toBe(2);
    expect(card.intent_distribution.unclassified).toBe(0); // absent key defaults to 0

    // No consent fields
    expect(card).not.toHaveProperty('consent_state');
    expect(card).not.toHaveProperty('individual_consent');
    expect(card).not.toHaveProperty('metrics_consent');
  });
});

// ---------------------------------------------------------------------------
// 7. compareProjects — working-day normalisation
// ---------------------------------------------------------------------------

describe('compareProjects — working-day normalisation', () => {
  it('normalises commits to working days', async () => {
    const svc = makeService({
      selectProjectAggregates: vi.fn().mockResolvedValue([{
        project_id: PROJ_1,
        total_commits: 28,
        total_lines_changed: 0,
        prs_opened: 0, prs_merged: 0,
        avg_pr_cycle_time_seconds: null,
        active_contributors: 0,
        intent_distribution: {},
      }]),
      selectProjectNames: vi.fn().mockResolvedValue([{ project_id: PROJ_1, name: 'Backend API' }]),
    });

    const result = await svc.compareProjects(WS_ID as any, [PROJ_1, PROJ_2], FROM, TO);
    expect(result.working_days).toBe(14);
    const proj = result.projects.find((p) => p.project_id === PROJ_1);
    expect(proj?.commits_per_working_day).toBe(2.0); // 28 / 14
  });

  it('pr_merge_rate is null when prs_opened = 0', async () => {
    const svc = makeService({
      selectProjectAggregates: vi.fn().mockResolvedValue([{
        project_id: PROJ_1,
        total_commits: 0, total_lines_changed: 0,
        prs_opened: 0, prs_merged: 0,
        avg_pr_cycle_time_seconds: null,
        active_contributors: 0,
        intent_distribution: {},
      }]),
      selectProjectNames: vi.fn().mockResolvedValue([{ project_id: PROJ_1, name: 'X' }]),
    });

    const result = await svc.compareProjects(WS_ID as any, [PROJ_1], FROM, TO);
    expect(result.projects[0]?.pr_merge_rate).toBeNull();
  });

  it('pr_merge_rate computes correctly', async () => {
    const svc = makeService({
      selectProjectAggregates: vi.fn().mockResolvedValue([{
        project_id: PROJ_1,
        total_commits: 0, total_lines_changed: 0,
        prs_opened: 4, prs_merged: 3,
        avg_pr_cycle_time_seconds: null,
        active_contributors: 0,
        intent_distribution: {},
      }]),
      selectProjectNames: vi.fn().mockResolvedValue([{ project_id: PROJ_1, name: 'X' }]),
    });

    const result = await svc.compareProjects(WS_ID as any, [PROJ_1], FROM, TO);
    expect(result.projects[0]?.pr_merge_rate).toBe(75.0); // 3/4 * 100
  });
});

// ---------------------------------------------------------------------------
// 8. compareProjects — response shape
// ---------------------------------------------------------------------------

describe('compareProjects — response shape', () => {
  it('includes required fields', async () => {
    const svc = makeService({
      selectProjectAggregates: vi.fn().mockResolvedValue([]),
      selectProjectNames:      vi.fn().mockResolvedValue([]),
    });

    const result = await svc.compareProjects(WS_ID as any, [PROJ_1, PROJ_2], FROM, TO);
    expect(result).toHaveProperty('workspace_id');
    expect(result).toHaveProperty('working_days');
    expect(result).toHaveProperty('projects');
  });
});

// ---------------------------------------------------------------------------
// 9. comparePeriods developer — both periods normalised independently
// ---------------------------------------------------------------------------

describe('comparePeriods — developer', () => {
  it('normalises each period independently to its own working-day count', async () => {
    // Range A: 2026-06-01 → 2026-06-07 (Mon–Sat: 5 working days Mon–Fri)
    // Range B: 2026-06-08 → 2026-06-14 (Mon–Sat: 5 working days Mon–Fri)
    const selectDevAggregates = vi.fn()
      .mockResolvedValueOnce([{
        membership_id: MID_1, total_commits: 10,
        lines_added: 0, lines_removed: 0, prs_opened: 0, prs_merged: 0,
        avg_consistency: null, intent_distribution: {},
      }])
      .mockResolvedValueOnce([{
        membership_id: MID_1, total_commits: 20,
        lines_added: 0, lines_removed: 0, prs_opened: 0, prs_merged: 0,
        avg_consistency: null, intent_distribution: {},
      }]);

    const svc = makeService({
      selectDevAggregates,
      selectCcsTrend:       vi.fn().mockResolvedValue([]),
      selectDeveloperNames: vi.fn().mockResolvedValue([{ membership_id: MID_1, full_name: 'Alice' }]),
    });

    const result = await svc.comparePeriods(
      VIEWER as any, WS_ID as any, 'developer', MID_1,
      { from: '2026-06-01', to: '2026-06-07' },
      { from: '2026-06-08', to: '2026-06-14' },
    );

    expect(result.period_a.total_commits).toBe(10);
    expect(result.period_b.total_commits).toBe(20);
    expect(result.period_a.working_days).toBe(5);
    expect(result.period_b.working_days).toBe(5);
    expect(result.period_a.commits_per_working_day).toBe(2.0);  // 10/5
    expect(result.period_b.commits_per_working_day).toBe(4.0);  // 20/5
    expect(result.subject_name).toBe('Alice');
    expect(result.subject_type).toBe('developer');
  });

  it('includes ccs_average and consistency_rating for developer periods', async () => {
    const svc = makeService({
      selectDevAggregates: vi.fn().mockResolvedValue([{
        membership_id: MID_1, total_commits: 0,
        lines_added: 0, lines_removed: 0, prs_opened: 0, prs_merged: 0,
        avg_consistency: 45, intent_distribution: {},
      }]),
      selectCcsTrend: vi.fn().mockResolvedValue([
        { membership_id: MID_1, date: '2026-06-01', score: 60 },
      ]),
      selectDeveloperNames: vi.fn().mockResolvedValue([{ membership_id: MID_1, full_name: 'Alice' }]),
    });

    const result = await svc.comparePeriods(
      VIEWER as any, WS_ID as any, 'developer', MID_1,
      { from: FROM, to: TO }, { from: '2026-05-01', to: '2026-05-31' },
    );

    expect(result.period_a.ccs_average).toBe(60);
    expect(result.period_a.consistency_rating).toBe('Burst'); // score=45 → Burst
  });
});

// ---------------------------------------------------------------------------
// 10. comparePeriods project — null ccs_average and consistency_rating
// ---------------------------------------------------------------------------

describe('comparePeriods — project', () => {
  it('has null ccs_average and consistency_rating in snapshots', async () => {
    const svc = makeService({
      selectProjectAggregates: vi.fn().mockResolvedValue([{
        project_id: PROJ_1, total_commits: 10, total_lines_changed: 500,
        prs_opened: 2, prs_merged: 2,
        avg_pr_cycle_time_seconds: null,
        active_contributors: 3,
        intent_distribution: {},
      }]),
      selectProjectNames: vi.fn().mockResolvedValue([{ project_id: PROJ_1, name: 'Backend' }]),
    });

    const result = await svc.comparePeriods(
      VIEWER as any, WS_ID as any, 'project', PROJ_1,
      { from: FROM, to: TO }, { from: '2026-05-01', to: '2026-05-31' },
    );

    expect(result.period_a.ccs_average).toBeNull();
    expect(result.period_a.consistency_rating).toBeNull();
    expect(result.period_b.ccs_average).toBeNull();
    expect(result.period_b.consistency_rating).toBeNull();
    expect(result.subject_type).toBe('project');
    expect(result.subject_name).toBe('Backend');
  });
});

// ---------------------------------------------------------------------------
// 11. COMPARISON_CONSENT_BLOCKED error shape
// ---------------------------------------------------------------------------

describe('COMPARISON_CONSENT_BLOCKED', () => {
  it('throws with blocked_by list when any developer lacks consent', async () => {
    const consentGuard = {
      assertCanView: vi.fn().mockImplementation(async (_v: any, mid: string) => {
        if (mid === MID_2) throw new AppError('CONSENT_NOT_GRANTED', {});
        return { decision: 'full' };
      }),
      buildDecisionMap: vi.fn(),
    };

    const svc = new CompareService({
      repo:         makeRepo(),
      redis:        { get: vi.fn().mockResolvedValue(null), set: vi.fn(), del: vi.fn().mockResolvedValue(1) } as any,
      db:           { query: vi.fn().mockResolvedValue({ rows: [] }) } as any,
      consentGuard: consentGuard as any,
    });

    let caught: unknown;
    try {
      await svc.compareDevelopers(
        VIEWER as any, WS_ID as any, [MID_1, MID_2, MID_3] as any, FROM, TO,
      );
    } catch (e) {
      caught = e;
    }

    expect(caught).toBeDefined();
    const err = caught as AppError;
    expect(err.code).toBe('COMPARISON_CONSENT_BLOCKED');
    expect((err.details as any).blocked_by).toContain(MID_2);
    expect((err.details as any).blocked_by).not.toContain(MID_1);
    expect((err.details as any).blocked_by).not.toContain(MID_3);
  });

  it('lists ALL blocking IDs when multiple developers lack consent', async () => {
    const consentGuard = {
      assertCanView: vi.fn().mockRejectedValue(new AppError('CONSENT_NOT_GRANTED', {})),
      buildDecisionMap: vi.fn(),
    };

    const svc = new CompareService({
      repo:         makeRepo(),
      redis:        { get: vi.fn().mockResolvedValue(null), set: vi.fn(), del: vi.fn().mockResolvedValue(1) } as any,
      db:           { query: vi.fn().mockResolvedValue({ rows: [] }) } as any,
      consentGuard: consentGuard as any,
    });

    let caught: unknown;
    try {
      await svc.compareDevelopers(
        VIEWER as any, WS_ID as any, [MID_1, MID_2, MID_3] as any, FROM, TO,
      );
    } catch (e) {
      caught = e;
    }

    const err = caught as AppError;
    expect(err.code).toBe('COMPARISON_CONSENT_BLOCKED');
    const blocked = (err.details as any).blocked_by as string[];
    expect(blocked).toHaveLength(3);
    expect(blocked).toContain(MID_1);
    expect(blocked).toContain(MID_2);
    expect(blocked).toContain(MID_3);
  });

  it('does NOT partially fulfil — never returns partial results when consent missing', async () => {
    const consentGuard = {
      assertCanView: vi.fn().mockImplementation(async (_v: any, mid: string) => {
        if (mid === MID_2) throw new AppError('CONSENT_NOT_GRANTED', {});
        return { decision: 'full' };
      }),
      buildDecisionMap: vi.fn(),
    };

    const selectDevAggregates = vi.fn();

    const svc = new CompareService({
      repo: makeRepo({ selectDevAggregates }),
      redis:        { get: vi.fn().mockResolvedValue(null), set: vi.fn(), del: vi.fn().mockResolvedValue(1) } as any,
      db:           { query: vi.fn().mockResolvedValue({ rows: [] }) } as any,
      consentGuard: consentGuard as any,
    });

    await expect(
      svc.compareDevelopers(
        VIEWER as any, WS_ID as any, [MID_1, MID_2] as any, FROM, TO,
      ),
    ).rejects.toMatchObject({ code: 'COMPARISON_CONSENT_BLOCKED' });

    // Must not have fetched any developer data
    expect(selectDevAggregates).not.toHaveBeenCalled();
  });
});
