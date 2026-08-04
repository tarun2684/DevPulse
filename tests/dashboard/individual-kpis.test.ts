/**
 * individual-kpis.test.ts
 * PRD §7.3 — Individual KPI dashboard unit tests.
 *
 * Tests:
 *  1. IndividualKpiQuerySchema validation
 *  2. ScoreTrendQuerySchema validation
 *  3. consistencyRatingFromScore — all thresholds
 *  4. normaliseIntent — rollup + absent keys default 0
 *  5. getIndividualKpis — full path: all fields computed correctly
 *  6. getIndividualKpis — score_trend_only branch
 *  7. getIndividualKpis — not_invited → throws CONSENT_NOT_GRANTED
 *  8. getIndividualKpis — paused → throws TRACKING_PAUSED
 *  9. getScoreTrend — accepted_no_consent → succeeds (score_trend_only)
 * 10. getScoreTrend — pending → throws CONSENT_NOT_GRANTED
 * 11. getScoreTrend — not_invited → throws CONSENT_NOT_GRANTED
 * 12. getScoreTrend — paused → throws TRACKING_PAUSED
 * 13. ccs_sub_scores is null when no scores in range
 * 14. most_active_project_id derived from most frequent busiest_project_id
 * 15. pr_ratio is null when prs_authored = 0
 * 16. streak_record is max across all weekly rows
 * 17. consent_status discriminant always present
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  IndividualKpiQuerySchema,
  ScoreTrendQuerySchema,
  consistencyRatingFromScore,
  normaliseIntent,
} from '../../src/modules/dashboard/individual-kpis.schemas.js';
import { IndividualKpisService } from '../../src/modules/dashboard/individual-kpis.service.js';
import type { IndividualKpisRepository } from '../../src/modules/dashboard/individual-kpis.repository.js';
import { AppError } from '../../src/shared/errors/codes.js';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const WS_ID  = '00000000-0000-0000-0000-000000000001' as any;
const MID_1  = '10000000-0000-0000-0000-000000000001' as any;
const FROM   = '2026-06-01';
const TO     = '2026-06-18';
const VIEWER = { membershipId: '99999999-0000-0000-0000-000000000001' as any, userId: 'u1', role: 'manager' as any, workspaceId: WS_ID };

function makeRepo(overrides: Partial<IndividualKpisRepository> = {}): IndividualKpisRepository {
  return {
    selectDeveloperName:      vi.fn().mockResolvedValue('Alice'),
    selectDailyAggregates:    vi.fn().mockResolvedValue({
      commitFrequency: [],
      linesChanged: [],
      intentRaw: {},
    }),
    selectWeeklyAggregates:   vi.fn().mockResolvedValue([]),
    selectScoreTrend:         vi.fn().mockResolvedValue({ trend: [], latest: null }),
    selectScoreTrendOnly:     vi.fn().mockResolvedValue({ trend: [], trend_7d: null, trend_30d: null }),
    selectActiveHoursHeatmap: vi.fn().mockResolvedValue([]),
    selectPrCounts:           vi.fn().mockResolvedValue({ prs_authored: 0, prs_reviewed: 0 }),
    ...overrides,
  } as unknown as IndividualKpisRepository;
}

function makeConsentRepo(state: {
  state: 'not_invited' | 'pending' | 'accepted_no_consent' | 'individual_consent' | 'paused';
  metrics_consent?: boolean;
} | null) {
  return {
    findByMembershipId: vi.fn().mockResolvedValue(
      state === null ? null : state,
    ),
  };
}

function makeConsentGuard() {
  return {
    assertCanView: vi.fn().mockResolvedValue({
      _tag: 'CheckedConsent',
      decision: 'full',
      subjectMembershipId: MID_1,
      scope: 'metrics',
    }),
    buildDecisionMap: vi.fn(),
  };
}

function makeSvc(
  repoOverrides: Partial<IndividualKpisRepository> = {},
  consentState: Parameters<typeof makeConsentRepo>[0] = { state: 'individual_consent', metrics_consent: true },
): IndividualKpisService {
  return new IndividualKpisService({
    repo:         makeRepo(repoOverrides),
    redis:        { get: vi.fn().mockResolvedValue(null), set: vi.fn(), del: vi.fn().mockResolvedValue(1) } as any,
    db:           { query: vi.fn().mockResolvedValue({ rows: [] }) } as any,
    consentGuard: makeConsentGuard() as any,
    consentRepo:  makeConsentRepo(consentState) as any,
  });
}

// ---------------------------------------------------------------------------
// 1. IndividualKpiQuerySchema validation
// ---------------------------------------------------------------------------

describe('IndividualKpiQuerySchema', () => {
  it('accepts valid date range', () => {
    const r = IndividualKpiQuerySchema.safeParse({ from: FROM, to: TO });
    expect(r.success).toBe(true);
  });

  it('accepts to = from (single day)', () => {
    const r = IndividualKpiQuerySchema.safeParse({ from: FROM, to: FROM });
    expect(r.success).toBe(true);
  });

  it('rejects to < from', () => {
    const r = IndividualKpiQuerySchema.safeParse({ from: TO, to: FROM });
    expect(r.success).toBe(false);
  });

  it('rejects range > 365 days', () => {
    const r = IndividualKpiQuerySchema.safeParse({ from: '2025-01-01', to: '2026-06-01' });
    expect(r.success).toBe(false);
  });

  it('rejects invalid date format', () => {
    const r = IndividualKpiQuerySchema.safeParse({ from: '01-06-2026', to: TO });
    expect(r.success).toBe(false);
  });

  it('rejects missing from', () => {
    const r = IndividualKpiQuerySchema.safeParse({ to: TO });
    expect(r.success).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// 2. ScoreTrendQuerySchema validation
// ---------------------------------------------------------------------------

describe('ScoreTrendQuerySchema', () => {
  it('defaults days to 30', () => {
    const r = ScoreTrendQuerySchema.safeParse({});
    expect(r.success).toBe(true);
    if (r.success) expect(r.data.days).toBe(30);
  });

  it('coerces string to number', () => {
    const r = ScoreTrendQuerySchema.safeParse({ days: '14' });
    expect(r.success).toBe(true);
    if (r.success) expect(r.data.days).toBe(14);
  });

  it('rejects days < 7', () => {
    const r = ScoreTrendQuerySchema.safeParse({ days: 6 });
    expect(r.success).toBe(false);
  });

  it('rejects days > 90', () => {
    const r = ScoreTrendQuerySchema.safeParse({ days: 91 });
    expect(r.success).toBe(false);
  });

  it('accepts boundary values 7 and 90', () => {
    expect(ScoreTrendQuerySchema.safeParse({ days: 7 }).success).toBe(true);
    expect(ScoreTrendQuerySchema.safeParse({ days: 90 }).success).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// 3. consistencyRatingFromScore
// ---------------------------------------------------------------------------

describe('consistencyRatingFromScore', () => {
  it('null → Irregular', () => expect(consistencyRatingFromScore(null)).toBe('Irregular'));
  it('0 → Irregular',    () => expect(consistencyRatingFromScore(0)).toBe('Irregular'));
  it('39.9 → Irregular', () => expect(consistencyRatingFromScore(39.9)).toBe('Irregular'));
  it('40 → Burst',       () => expect(consistencyRatingFromScore(40)).toBe('Burst'));
  it('69.9 → Burst',     () => expect(consistencyRatingFromScore(69.9)).toBe('Burst'));
  it('70 → Steady',      () => expect(consistencyRatingFromScore(70)).toBe('Steady'));
  it('100 → Steady',     () => expect(consistencyRatingFromScore(100)).toBe('Steady'));
});

// ---------------------------------------------------------------------------
// 4. normaliseIntent
// ---------------------------------------------------------------------------

describe('normaliseIntent', () => {
  it('sets all keys present in input', () => {
    const r = normaliseIntent({ feature: '5', bugfix: '2' });
    expect(r.feature).toBe(5);
    expect(r.bugfix).toBe(2);
  });

  it('absent keys default to 0', () => {
    const r = normaliseIntent({ feature: '3' });
    expect(r.refactor).toBe(0);
    expect(r.unclassified).toBe(0);
  });

  it('null input → all zeros', () => {
    const r = normaliseIntent(null);
    expect(r.feature).toBe(0);
    expect(r.chore).toBe(0);
  });

  it('undefined input → all zeros', () => {
    const r = normaliseIntent(undefined);
    expect(r.docs).toBe(0);
  });

  it('sums numeric string values correctly', () => {
    const r = normaliseIntent({ test: '10', docs: '3' });
    expect(r.test).toBe(10);
    expect(r.docs).toBe(3);
  });
});

// ---------------------------------------------------------------------------
// 5. getIndividualKpis — full path
// ---------------------------------------------------------------------------

describe('getIndividualKpis — consent_status=full', () => {
  it('returns full response when individual_consent + metrics_consent=true', async () => {
    const svc = makeSvc(
      {
        selectDeveloperName: vi.fn().mockResolvedValue('Alice'),
        selectDailyAggregates: vi.fn().mockResolvedValue({
          commitFrequency: [{ date: '2026-06-02', commits: 3 }],
          linesChanged:    [{ date: '2026-06-02', lines_added: 100, lines_removed: 20 }],
          intentRaw:       { feature: '5', bugfix: '2' },
        }),
        selectWeeklyAggregates: vi.fn().mockResolvedValue([
          { week_start: '2026-06-02', consistency_score: 75, streak_count: 7, busiest_project_id: 'proj-a' },
          { week_start: '2026-05-26', consistency_score: 65, streak_count: 5, busiest_project_id: 'proj-a' },
        ]),
        selectScoreTrend: vi.fn().mockResolvedValue({
          trend: [{ date: '2026-06-02', score: 82.5 }],
          latest: {
            date: '2026-06-02', score: 82.5,
            consistency: 88, depth: 75, message_quality: 80,
            review_participation: 90, spread: 70,
            trend_7d: 2.1, trend_30d: 5.3,
            weights_used: { consistency_w: 0.25, depth_w: 0.20, message_quality_w: 0.20, review_participation_w: 0.20, spread_w: 0.15 },
          },
        }),
        selectActiveHoursHeatmap: vi.fn().mockResolvedValue([
          { day_of_week: 1, hour_of_day: 10, commit_count: 12 },
        ]),
        selectPrCounts: vi.fn().mockResolvedValue({ prs_authored: 5, prs_reviewed: 8 }),
      },
      { state: 'individual_consent', metrics_consent: true },
    );

    const result = await svc.getIndividualKpis(VIEWER, WS_ID, MID_1, FROM, TO) as any;

    expect(result.consent_status).toBe('full');
    expect(result.developer_name).toBe('Alice');
    expect(result.commit_frequency_chart).toHaveLength(1);
    expect(result.commit_frequency_chart[0].commits).toBe(3);
    expect(result.lines_changed_chart[0].lines_added).toBe(100);
    expect(result.ccs_trend).toHaveLength(1);
    expect(result.ccs_sub_scores).not.toBeNull();
    expect(result.ccs_sub_scores.consistency).toBe(88);
    expect(result.active_hours_heatmap).toHaveLength(1);
    expect(result.prs_authored).toBe(5);
    expect(result.prs_reviewed).toBe(8);
    expect(result.pr_ratio).toBe(1.6);
    expect(result.current_streak).toBe(7);   // most recent week (DESC order)
    expect(result.streak_record).toBe(7);    // max across rows
    expect(result.most_active_project_id).toBe('proj-a');
    expect(result.consistency_rating).toBe('Steady');  // avg(75,65)=70 → Steady
    expect(result.consistency_score).toBe(70);
    expect(result.commit_intent_breakdown.feature).toBe(5);
    expect(result.commit_intent_breakdown.refactor).toBe(0);
    expect(result.trend_7d).toBe(2.1);
    expect(result.trend_30d).toBe(5.3);
  });

  it('ccs_sub_scores is null when no scores in range', async () => {
    const svc = makeSvc(
      { selectScoreTrend: vi.fn().mockResolvedValue({ trend: [], latest: null }) },
      { state: 'individual_consent', metrics_consent: true },
    );
    const result = await svc.getIndividualKpis(VIEWER, WS_ID, MID_1, FROM, TO) as any;
    expect(result.ccs_sub_scores).toBeNull();
    expect(result.trend_7d).toBeNull();
  });

  it('streak_record is the maximum streak across all weekly rows', async () => {
    const svc = makeSvc(
      {
        selectWeeklyAggregates: vi.fn().mockResolvedValue([
          { week_start: '2026-06-09', consistency_score: null, streak_count: 3, busiest_project_id: null },
          { week_start: '2026-06-02', consistency_score: null, streak_count: 12, busiest_project_id: null },
          { week_start: '2026-05-26', consistency_score: null, streak_count: 5, busiest_project_id: null },
        ]),
      },
      { state: 'individual_consent', metrics_consent: true },
    );
    const result = await svc.getIndividualKpis(VIEWER, WS_ID, MID_1, FROM, TO) as any;
    expect(result.streak_record).toBe(12);
    expect(result.current_streak).toBe(3);  // first row (DESC)
  });

  it('most_active_project_id is the most frequently appearing busiest_project_id', async () => {
    const svc = makeSvc(
      {
        selectWeeklyAggregates: vi.fn().mockResolvedValue([
          { week_start: '2026-06-09', consistency_score: null, streak_count: 0, busiest_project_id: 'proj-b' },
          { week_start: '2026-06-02', consistency_score: null, streak_count: 0, busiest_project_id: 'proj-a' },
          { week_start: '2026-05-26', consistency_score: null, streak_count: 0, busiest_project_id: 'proj-a' },
        ]),
      },
      { state: 'individual_consent', metrics_consent: true },
    );
    const result = await svc.getIndividualKpis(VIEWER, WS_ID, MID_1, FROM, TO) as any;
    expect(result.most_active_project_id).toBe('proj-a');
  });

  it('most_active_project_id is null when no weekly rows', async () => {
    const svc = makeSvc(
      { selectWeeklyAggregates: vi.fn().mockResolvedValue([]) },
      { state: 'individual_consent', metrics_consent: true },
    );
    const result = await svc.getIndividualKpis(VIEWER, WS_ID, MID_1, FROM, TO) as any;
    expect(result.most_active_project_id).toBeNull();
  });

  it('pr_ratio is null when prs_authored = 0', async () => {
    const svc = makeSvc(
      { selectPrCounts: vi.fn().mockResolvedValue({ prs_authored: 0, prs_reviewed: 3 }) },
      { state: 'individual_consent', metrics_consent: true },
    );
    const result = await svc.getIndividualKpis(VIEWER, WS_ID, MID_1, FROM, TO) as any;
    expect(result.pr_ratio).toBeNull();
  });

  it('consistency_rating=Irregular when no weekly rows (null score)', async () => {
    const svc = makeSvc(
      { selectWeeklyAggregates: vi.fn().mockResolvedValue([]) },
      { state: 'individual_consent', metrics_consent: true },
    );
    const result = await svc.getIndividualKpis(VIEWER, WS_ID, MID_1, FROM, TO) as any;
    expect(result.consistency_rating).toBe('Irregular');
    expect(result.consistency_score).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// 6. getIndividualKpis — score_trend_only branch
// ---------------------------------------------------------------------------

describe('getIndividualKpis — consent_status=score_trend_only', () => {
  const TREND_STATES: Parameters<typeof makeConsentRepo>[0][] = [
    { state: 'pending' },
    { state: 'accepted_no_consent' },
    { state: 'individual_consent', metrics_consent: false },
  ];

  for (const consentState of TREND_STATES) {
    it(`state=${JSON.stringify(consentState)} → score_trend_only`, async () => {
      const selectScoreTrendOnly = vi.fn().mockResolvedValue({
        trend:    [{ date: FROM, score: 79.1 }],
        trend_7d: 1.5,
        trend_30d: -0.8,
      });
      const svc = makeSvc({ selectScoreTrendOnly } as any, consentState);

      const result = await svc.getIndividualKpis(VIEWER, WS_ID, MID_1, FROM, TO) as any;

      expect(result.consent_status).toBe('score_trend_only');
      expect(result.ccs_trend).toHaveLength(1);
      expect(result.trend_7d).toBe(1.5);
      // No individual fields
      expect(result.developer_name).toBeUndefined();
      expect(result.commit_frequency_chart).toBeUndefined();
      expect(result.ccs_sub_scores).toBeUndefined();
    });
  }
});

// ---------------------------------------------------------------------------
// 7. getIndividualKpis — not_invited → CONSENT_NOT_GRANTED
// ---------------------------------------------------------------------------

describe('getIndividualKpis — not_invited', () => {
  it('throws CONSENT_NOT_GRANTED', async () => {
    const svc = makeSvc({}, null);  // null = not_invited (no row)
    await expect(
      svc.getIndividualKpis(VIEWER, WS_ID, MID_1, FROM, TO),
    ).rejects.toMatchObject({ code: 'CONSENT_NOT_GRANTED' });
  });

  it('throws CONSENT_NOT_GRANTED for state=not_invited', async () => {
    const svc = makeSvc({}, { state: 'not_invited' });
    await expect(
      svc.getIndividualKpis(VIEWER, WS_ID, MID_1, FROM, TO),
    ).rejects.toMatchObject({ code: 'CONSENT_NOT_GRANTED' });
  });
});

// ---------------------------------------------------------------------------
// 8. getIndividualKpis — paused → TRACKING_PAUSED
// ---------------------------------------------------------------------------

describe('getIndividualKpis — paused', () => {
  it('throws TRACKING_PAUSED', async () => {
    const svc = makeSvc({}, { state: 'paused' });
    await expect(
      svc.getIndividualKpis(VIEWER, WS_ID, MID_1, FROM, TO),
    ).rejects.toMatchObject({ code: 'TRACKING_PAUSED' });
  });
});

// ---------------------------------------------------------------------------
// 9. getScoreTrend — accepted_no_consent → succeeds
// ---------------------------------------------------------------------------

describe('getScoreTrend', () => {
  it('accepted_no_consent → returns score_trend_only', async () => {
    const selectScoreTrendOnly = vi.fn().mockResolvedValue({
      trend:    [{ date: FROM, score: 75.0 }],
      trend_7d: 1.0,
      trend_30d: 2.0,
    });
    const svc = makeSvc({ selectScoreTrendOnly } as any, { state: 'accepted_no_consent' });

    const result = await svc.getScoreTrend(WS_ID, MID_1, 30);

    expect(result.consent_status).toBe('score_trend_only');
    expect(result.trend).toHaveLength(1);
    expect(result.trend_7d).toBe(1.0);
    expect(result.membership_id).toBe(MID_1);
  });

  it('individual_consent + metrics_consent=false → returns score_trend_only', async () => {
    const svc = makeSvc({}, { state: 'individual_consent', metrics_consent: false });
    const result = await svc.getScoreTrend(WS_ID, MID_1, 14);
    expect(result.consent_status).toBe('score_trend_only');
  });

  it('individual_consent + metrics_consent=true → returns score_trend_only (trend endpoint always trend-only)', async () => {
    const svc = makeSvc({}, { state: 'individual_consent', metrics_consent: true });
    const result = await svc.getScoreTrend(WS_ID, MID_1, 30);
    expect(result.consent_status).toBe('score_trend_only');
  });

  // ---------------------------------------------------------------------------
  // 10. getScoreTrend — pending → throws
  // ---------------------------------------------------------------------------

  it('pending → throws CONSENT_NOT_GRANTED', async () => {
    const svc = makeSvc({}, { state: 'pending' });
    await expect(svc.getScoreTrend(WS_ID, MID_1, 30)).rejects.toMatchObject({
      code: 'CONSENT_NOT_GRANTED',
    });
  });

  // ---------------------------------------------------------------------------
  // 11. getScoreTrend — not_invited → throws
  // ---------------------------------------------------------------------------

  it('not_invited (null row) → throws CONSENT_NOT_GRANTED', async () => {
    const svc = makeSvc({}, null);
    await expect(svc.getScoreTrend(WS_ID, MID_1, 30)).rejects.toMatchObject({
      code: 'CONSENT_NOT_GRANTED',
    });
  });

  it('state=not_invited → throws CONSENT_NOT_GRANTED', async () => {
    const svc = makeSvc({}, { state: 'not_invited' });
    await expect(svc.getScoreTrend(WS_ID, MID_1, 30)).rejects.toMatchObject({
      code: 'CONSENT_NOT_GRANTED',
    });
  });

  // ---------------------------------------------------------------------------
  // 12. getScoreTrend — paused → throws
  // ---------------------------------------------------------------------------

  it('paused → throws TRACKING_PAUSED', async () => {
    const svc = makeSvc({}, { state: 'paused' });
    await expect(svc.getScoreTrend(WS_ID, MID_1, 30)).rejects.toMatchObject({
      code: 'TRACKING_PAUSED',
    });
  });
});

// ---------------------------------------------------------------------------
// 17. consent_status discriminant always present in response
// ---------------------------------------------------------------------------

describe('consent_status always present', () => {
  it('full response always has consent_status=full', async () => {
    const svc = makeSvc({}, { state: 'individual_consent', metrics_consent: true });
    const r = await svc.getIndividualKpis(VIEWER, WS_ID, MID_1, FROM, TO) as any;
    expect(r).toHaveProperty('consent_status', 'full');
  });

  it('trend-only response always has consent_status=score_trend_only', async () => {
    const svc = makeSvc({}, { state: 'accepted_no_consent' });
    const r = await svc.getIndividualKpis(VIEWER, WS_ID, MID_1, FROM, TO) as any;
    expect(r).toHaveProperty('consent_status', 'score_trend_only');
  });

  it('score-trend endpoint always has consent_status=score_trend_only', async () => {
    const svc = makeSvc({}, { state: 'accepted_no_consent' });
    const r = await svc.getScoreTrend(WS_ID, MID_1, 30);
    expect(r).toHaveProperty('consent_status', 'score_trend_only');
  });
});
