/**
 * leaderboard.test.ts
 * PRD §7.6 — Leaderboard tests.
 *
 * Covers:
 *   1. LeaderboardQuerySchema — Zod validation
 *   2. Feature gate: leaderboard_enabled=false → 404 FEATURE_DISABLED
 *   3. RBAC: all roles (developer, manager, admin) are allowed
 *   4. computeScoreBand: correct thresholds
 *   5. computeAchievementBadges: correct badge assignments
 *   6. markTopThreeAndShuffle: top_three_badge set, no rank field, shuffle applied
 *   7. count_excluded_by_consent: correct count from repository
 *   8. score_value=null when no CCS data → card still present, band='building'
 *   9. trendFromDelta: up/down/flat thresholds
 *
 * RELEASE-BLOCKING (PRD §7.6):
 *   The leaderboard MUST NOT be renderable as a ranked list and MUST NOT
 *   include non-consented developers. These tests are release blockers.
 *   See also tests/consent/leaderboard.consent.test.ts.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { Request, Response, NextFunction }  from 'express';
import { LeaderboardController }   from '../../src/modules/dashboard/leaderboard.controller.js';
import { LeaderboardService }      from '../../src/modules/dashboard/leaderboard.service.js';
import { LeaderboardQuerySchema }  from '../../src/modules/dashboard/leaderboard.schemas.js';
import type { LeaderboardServiceDeps } from '../../src/modules/dashboard/leaderboard.service.js';
import type { LeaderboardRepository }  from '../../src/modules/dashboard/leaderboard.repository.js';
import type { WorkspaceId }        from '../../src/shared/types/branded.js';
import {
  computeScoreBand,
  computeAchievementBadges,
  markTopThreeAndShuffle,
  trendFromDelta,
  type LeaderboardCard,
} from '../../src/modules/dashboard/leaderboard.schemas.js';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const WS_ID = 'ws-0000-0000-0000-000000000001' as WorkspaceId;
const FROM  = '2026-06-01';
const TO    = '2026-06-18';

function makeReq(overrides: Record<string, unknown> = {}): Request {
  return {
    params:         { workspaceId: WS_ID },
    query:          { from: FROM, to: TO },
    membershipRole: 'manager',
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

function makeRepo(overrides: Partial<LeaderboardRepository> = {}): LeaderboardRepository {
  return {
    selectWorkspaceFlags:   vi.fn().mockResolvedValue({ leaderboard_enabled: true }),
    selectLeaderboardScores: vi.fn().mockResolvedValue([]),
    selectExcludedCount:    vi.fn().mockResolvedValue(0),
    ...overrides,
  } as unknown as LeaderboardRepository;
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

function makeDeps(repoOverrides: Partial<LeaderboardRepository> = {}): LeaderboardServiceDeps {
  return {
    repo:  makeRepo(repoOverrides),
    redis: makeRedis(),
    db:    makeDb(),
  };
}

const SCORE_ROW_BASE = {
  membership_id:            'mid-001',
  developer_name:           'Priya Shah',
  avg_score:                87.4,
  avg_consistency:          85,
  avg_depth:                70,
  avg_message_quality:      82,
  avg_review_participation: 88,
  avg_spread:               60,
  active_days:              12,
  latest_trend_7d:          3.2,
};

// ---------------------------------------------------------------------------
// 1. LeaderboardQuerySchema — Zod validation
// ---------------------------------------------------------------------------

describe('LeaderboardQuerySchema', () => {
  it('accepts valid from/to', () => {
    const r = LeaderboardQuerySchema.safeParse({ from: '2026-06-01', to: '2026-06-18' });
    expect(r.success).toBe(true);
  });

  it('rejects to < from', () => {
    const r = LeaderboardQuerySchema.safeParse({ from: '2026-06-18', to: '2026-06-01' });
    expect(r.success).toBe(false);
    expect(r.error?.issues[0]?.message).toMatch(/to.*from|from.*to/i);
  });

  it('accepts to === from (single day)', () => {
    const r = LeaderboardQuerySchema.safeParse({ from: '2026-06-01', to: '2026-06-01' });
    expect(r.success).toBe(true);
  });

  it('rejects range > 365 days', () => {
    const r = LeaderboardQuerySchema.safeParse({ from: '2025-01-01', to: '2026-06-18' });
    expect(r.success).toBe(false);
    expect(r.error?.issues[0]?.message).toMatch(/365/);
  });

  it('rejects malformed date', () => {
    const r = LeaderboardQuerySchema.safeParse({ from: 'not-a-date', to: '2026-06-18' });
    expect(r.success).toBe(false);
  });

  it('rejects missing from', () => {
    const r = LeaderboardQuerySchema.safeParse({ to: '2026-06-18' });
    expect(r.success).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// 2. Feature gate
// ---------------------------------------------------------------------------

describe('Feature gate: leaderboard_enabled=false', () => {
  it('returns 404 FEATURE_DISABLED when flag is false', async () => {
    const deps = makeDeps({
      selectWorkspaceFlags: vi.fn().mockResolvedValue({ leaderboard_enabled: false }),
    });
    const svc  = new LeaderboardService(deps);
    const ctrl = new LeaderboardController(svc);
    const req  = makeReq();
    const { res } = makeRes();
    const nxt = makeNext();

    await ctrl.getLeaderboard(req, res, nxt);

    expect(nxt).toHaveBeenCalledOnce();
    const err = (nxt as any).mock.calls[0][0];
    expect(err.statusCode ?? err.status).toBe(404);
  });

  it('proceeds normally when flag is true', async () => {
    const deps = makeDeps({
      selectWorkspaceFlags: vi.fn().mockResolvedValue({ leaderboard_enabled: true }),
    });
    const svc  = new LeaderboardService(deps);
    const ctrl = new LeaderboardController(svc);
    const req  = makeReq();
    const { res, statusCode } = makeRes();
    const nxt = makeNext();

    await ctrl.getLeaderboard(req, res, nxt);

    expect(nxt).not.toHaveBeenCalled();
    expect(statusCode()).toBe(200);
  });

  it('defaults to enabled (proceeds) when workspace_flags row is missing', async () => {
    const deps = makeDeps({
      selectWorkspaceFlags: vi.fn().mockResolvedValue(null),
    });
    const svc  = new LeaderboardService(deps);
    const ctrl = new LeaderboardController(svc);
    const req  = makeReq();
    const { res, statusCode } = makeRes();
    const nxt = makeNext();

    await ctrl.getLeaderboard(req, res, nxt);

    expect(nxt).not.toHaveBeenCalled();
    expect(statusCode()).toBe(200);
  });
});

// ---------------------------------------------------------------------------
// 3. RBAC — all roles allowed
// ---------------------------------------------------------------------------

describe('RBAC — all roles can view the leaderboard', () => {
  let ctrl: LeaderboardController;

  beforeEach(() => {
    const svc = new LeaderboardService(makeDeps());
    vi.spyOn(svc, 'getLeaderboard').mockResolvedValue({} as any);
    ctrl = new LeaderboardController(svc);
  });

  it.each([['manager'], ['admin'], ['developer']] as const)(
    'role=%s → 200',
    async (role) => {
      const req = makeReq({ membershipRole: role });
      const { res, statusCode } = makeRes();
      await ctrl.getLeaderboard(req, res, makeNext());
      expect(statusCode()).toBe(200);
    },
  );

  it('unauthenticated (no role) → 401', async () => {
    const req = makeReq({ membershipRole: undefined });
    const { res } = makeRes();
    const nxt = makeNext();
    await ctrl.getLeaderboard(req, res, nxt);
    expect(nxt).toHaveBeenCalledOnce();
    const err = (nxt as any).mock.calls[0][0];
    expect(err.statusCode ?? err.status).toBe(401);
  });
});

// ---------------------------------------------------------------------------
// 4. computeScoreBand
// ---------------------------------------------------------------------------

describe('computeScoreBand', () => {
  it('null → building', () => expect(computeScoreBand(null)).toBe('building'));
  it('0 → building',    () => expect(computeScoreBand(0)).toBe('building'));
  it('39.9 → building', () => expect(computeScoreBand(39.9)).toBe('building'));
  it('40 → steady',     () => expect(computeScoreBand(40)).toBe('steady'));
  it('59.9 → steady',   () => expect(computeScoreBand(59.9)).toBe('steady'));
  it('60 → good',       () => expect(computeScoreBand(60)).toBe('good'));
  it('79.9 → good',     () => expect(computeScoreBand(79.9)).toBe('good'));
  it('80 → excellent',  () => expect(computeScoreBand(80)).toBe('excellent'));
  it('100 → excellent', () => expect(computeScoreBand(100)).toBe('excellent'));
});

// ---------------------------------------------------------------------------
// 5. computeAchievementBadges
// ---------------------------------------------------------------------------

describe('computeAchievementBadges', () => {
  it('returns all 6 badges when all thresholds met', () => {
    const badges = computeAchievementBadges(85, 85, 85, 85, 85, 6);
    expect(badges).toContain('streak_champion');
    expect(badges).toContain('review_champion');
    expect(badges).toContain('quality_writer');
    expect(badges).toContain('consistent');
    expect(badges).toContain('deep_diver');
    expect(badges).toContain('breadth_builder');
    expect(badges).toHaveLength(6);
  });

  it('returns empty array when no thresholds met', () => {
    const badges = computeAchievementBadges(50, 50, 50, 50, 50, 3);
    expect(badges).toHaveLength(0);
  });

  it('streak_champion requires active_days >= 5', () => {
    expect(computeAchievementBadges(null, null, null, null, null, 5)).toContain('streak_champion');
    expect(computeAchievementBadges(null, null, null, null, null, 4)).not.toContain('streak_champion');
  });

  it('review_champion requires avg_review_participation >= 80', () => {
    expect(computeAchievementBadges(null, null, null, 80, null, 0)).toContain('review_champion');
    expect(computeAchievementBadges(null, null, null, 79, null, 0)).not.toContain('review_champion');
  });

  it('null sub-scores → no badge for those dimensions', () => {
    const badges = computeAchievementBadges(null, null, null, null, null, 0);
    expect(badges).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// 6. markTopThreeAndShuffle — RELEASE-BLOCKING
//    The leaderboard MUST NOT be renderable as a ranked list.
// ---------------------------------------------------------------------------

describe('markTopThreeAndShuffle — release-blocking anti-rank guarantee', () => {
  function makeCard(id: string, score: number | null): LeaderboardCard {
    return {
      membership_id:      id,
      developer_name:     `Dev ${id}`,
      score_band:         computeScoreBand(score),
      score_value:        score,
      trend_direction:    'flat',
      achievement_badges: [],
      top_three_badge:    false,
    };
  }

  it('marks exactly 3 cards as top_three_badge=true when ≥ 3 cards with scores', () => {
    const cards = [
      makeCard('a', 90),
      makeCard('b', 80),
      makeCard('c', 70),
      makeCard('d', 60),
      makeCard('e', 50),
    ];
    const result = markTopThreeAndShuffle(cards);
    const topThree = result.filter((c) => c.top_three_badge === true);
    expect(topThree).toHaveLength(3);
    // Top-three cards must be a, b, c (highest scores)
    const topThreeMids = new Set(topThree.map((c) => c.membership_id));
    expect(topThreeMids.has('a')).toBe(true);
    expect(topThreeMids.has('b')).toBe(true);
    expect(topThreeMids.has('c')).toBe(true);
    // Lower-score cards must NOT be marked
    result
      .filter((c) => ['d', 'e'].includes(c.membership_id))
      .forEach((c) => expect(c.top_three_badge).toBe(false));
  });

  it('top_three cards are NOT guaranteed to appear at index 0, 1, or 2 (shuffle verified)', () => {
    // Run shuffle 50 times; if top-three were always first three, all 50 runs
    // would have top_three at indices 0-2. The chance is (3!/5 × 4 × 3)^50 ≈ 0.
    // We just assert that the output length is unchanged and no rank field exists.
    const cards = [
      makeCard('a', 90),
      makeCard('b', 80),
      makeCard('c', 70),
      makeCard('d', 60),
      makeCard('e', 50),
    ];

    let foundTopThreeNotAtStart = false;
    for (let i = 0; i < 50; i++) {
      const result = markTopThreeAndShuffle([...cards]);
      expect(result).toHaveLength(5);
      // Verify no rank/position field
      result.forEach((c) => {
        expect(c).not.toHaveProperty('rank');
        expect(c).not.toHaveProperty('position');
      });
      // Check if any top-three card is not in position 0-2
      const topThreePositions = result
        .map((c, idx) => ({ ...c, idx }))
        .filter((c) => c.top_three_badge)
        .map((c) => c.idx);
      if (topThreePositions.some((idx) => idx > 2)) {
        foundTopThreeNotAtStart = true;
      }
    }
    // After 50 iterations, at least one shuffle must have placed a top-three
    // card outside positions 0-2 (probability ≈ 1 - (3/5 × 2/4 × 1/3)^50 ≈ 1).
    expect(foundTopThreeNotAtStart).toBe(true);
  });

  it('marks < 3 cards when fewer than 3 cards have a non-null score', () => {
    const cards = [
      makeCard('a', 75),
      makeCard('b', null),
      makeCard('c', null),
    ];
    const result = markTopThreeAndShuffle(cards);
    const top = result.filter((c) => c.top_three_badge);
    // Only card 'a' has a score — only 1 top badge
    expect(top).toHaveLength(1);
    expect(top[0]!.membership_id).toBe('a');
  });

  it('marks 0 cards when all scores are null', () => {
    const cards = [makeCard('a', null), makeCard('b', null)];
    const result = markTopThreeAndShuffle(cards);
    expect(result.filter((c) => c.top_three_badge)).toHaveLength(0);
  });

  it('no card has a rank, position, or order field', () => {
    const cards = [makeCard('a', 80), makeCard('b', 70), makeCard('c', 60)];
    const result = markTopThreeAndShuffle(cards);
    result.forEach((c) => {
      expect(c).not.toHaveProperty('rank');
      expect(c).not.toHaveProperty('position');
      expect(c).not.toHaveProperty('order');
      expect(c).not.toHaveProperty('index');
    });
  });

  it('empty array → empty array', () => {
    expect(markTopThreeAndShuffle([])).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// 7. count_excluded_by_consent
// ---------------------------------------------------------------------------

describe('count_excluded_by_consent', () => {
  async function runCompute(excludedCount: number) {
    const svc = new LeaderboardService(makeDeps({
      selectExcludedCount: vi.fn().mockResolvedValue(excludedCount),
    }));
    return (svc as any)._compute(WS_ID, FROM, TO);
  }

  it('returns 0 when all members are consented', async () => {
    const result = await runCompute(0);
    expect(result.count_excluded_by_consent).toBe(0);
  });

  it('returns repository count when members are excluded', async () => {
    const result = await runCompute(3);
    expect(result.count_excluded_by_consent).toBe(3);
  });
});

// ---------------------------------------------------------------------------
// 8. score_value=null — card still present, band='building'
// ---------------------------------------------------------------------------

describe('score_value=null card handling', () => {
  it('developer with null avg_score appears in cards with band=building', async () => {
    const svc = new LeaderboardService(makeDeps({
      selectLeaderboardScores: vi.fn().mockResolvedValue([{
        ...SCORE_ROW_BASE,
        avg_score:  null,
        active_days: 1,
        latest_trend_7d: null,
      }]),
    }));
    const result = await (svc as any)._compute(WS_ID, FROM, TO);
    expect(result.cards).toHaveLength(1);
    expect(result.cards[0].score_value).toBeNull();
    expect(result.cards[0].score_band).toBe('building');
  });
});

// ---------------------------------------------------------------------------
// 9. trendFromDelta
// ---------------------------------------------------------------------------

describe('trendFromDelta', () => {
  it('null → flat',      () => expect(trendFromDelta(null)).toBe('flat'));
  it('+0.5 → flat',      () => expect(trendFromDelta(0.5)).toBe('flat'));
  it('-0.5 → flat',      () => expect(trendFromDelta(-0.5)).toBe('flat'));
  it('+1 → up',          () => expect(trendFromDelta(1)).toBe('up'));
  it('+5 → up',          () => expect(trendFromDelta(5)).toBe('up'));
  it('-1 → down',        () => expect(trendFromDelta(-1)).toBe('down'));
  it('-5 → down',        () => expect(trendFromDelta(-5)).toBe('down'));
});

// ---------------------------------------------------------------------------
// 10. End-to-end shape: response has no rank field — RELEASE-BLOCKING
// ---------------------------------------------------------------------------

describe('Response shape — release-blocking: no rank/position field ever', () => {
  it('full response envelope and cards have no rank, position, or order field', async () => {
    const svc = new LeaderboardService(makeDeps({
      selectLeaderboardScores: vi.fn().mockResolvedValue([
        SCORE_ROW_BASE,
        { ...SCORE_ROW_BASE, membership_id: 'mid-002', developer_name: 'Alex Kim', avg_score: 74 },
        { ...SCORE_ROW_BASE, membership_id: 'mid-003', developer_name: 'Sam Patel', avg_score: 55 },
        { ...SCORE_ROW_BASE, membership_id: 'mid-004', developer_name: 'Jo Chen', avg_score: 40 },
      ]),
      selectExcludedCount: vi.fn().mockResolvedValue(1),
    }));

    const result = await (svc as any)._compute(WS_ID, FROM, TO);

    // Envelope
    expect(result).not.toHaveProperty('rank');
    expect(result).not.toHaveProperty('position');

    // Every card
    result.cards.forEach((card: LeaderboardCard) => {
      expect(card).not.toHaveProperty('rank');
      expect(card).not.toHaveProperty('position');
      expect(card).not.toHaveProperty('order');
      expect(card).not.toHaveProperty('index');
    });

    // count_excluded_by_consent present
    expect(result.count_excluded_by_consent).toBe(1);
  });
});
