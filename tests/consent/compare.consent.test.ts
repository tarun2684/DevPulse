/**
 * compare.consent.test.ts  — RELEASE-BLOCKING
 * PRD §7.5 — Comparative Views: consent enforcement matrix.
 *
 * This file is a RELEASE BLOCKER. It must pass before the feature ships.
 *
 * Covers:
 *  A. "Any-non-consented blocks the whole comparison" rule
 *     5-state × position matrix for /compare/developers
 *     States: not_invited, pending, accepted_no_consent,
 *             individual_consent(metrics=false), paused → blocks (403)
 *             individual_consent(metrics=true)          → passes (included)
 *
 *  B. Mixed consent — some consented, some not → ALWAYS blocks
 *     (never a partial response leaking who consented)
 *
 *  C. /compare/periods developer subject — same blocking rule
 *
 *  D. /compare/projects — consent guard NEVER called regardless of state
 *
 *  E. /compare/periods project subject — consent guard NEVER called
 *
 *  F. COMPARISON_CONSENT_BLOCKED response always names blocking IDs
 *
 *  G. When all N developers are consented → comparison succeeds with N cards
 */

import { describe, it, expect, vi } from 'vitest';
import { CompareService }            from '../../src/modules/dashboard/compare.service.js';
import type { CompareRepository }    from '../../src/modules/dashboard/compare.repository.js';
import { AppError, ERROR_CODES }     from '../../src/shared/errors/codes.js';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const WS_ID  = '00000000-0000-0000-0000-000000000001' as any;
const MID_1  = '10000000-0000-0000-0000-000000000001' as any;
const MID_2  = '10000000-0000-0000-0000-000000000002' as any;
const MID_3  = '10000000-0000-0000-0000-000000000003' as any;
const PROJ_1 = '20000000-0000-0000-0000-000000000001';
const FROM   = '2026-06-01';
const TO     = '2026-06-18';
const VIEWER = { membershipId: MID_1, role: 'manager' };

type ConsentState =
  | 'not_invited'
  | 'pending'
  | 'accepted_no_consent'
  | 'individual_consent_metrics_false'
  | 'individual_consent_metrics_true'
  | 'paused';

/** Build a ConsentGuard mock from a per-membership-ID state map. */
function makeConsentGuardFromStates(states: Map<string, ConsentState>) {
  return {
    assertCanView: vi.fn().mockImplementation(async (_viewer: any, mid: string, _scope: string) => {
      const state = states.get(mid) ?? 'not_invited';
      switch (state) {
        case 'individual_consent_metrics_true':
          return { decision: 'full' };
        case 'individual_consent_metrics_false':
          throw new AppError('CONSENT_NOT_GRANTED', { reason: 'metrics_consent_false' });
        case 'paused':
          throw new AppError('TRACKING_PAUSED', {});
        default:
          // not_invited, pending, accepted_no_consent
          throw new AppError('CONSENT_NOT_GRANTED', {});
      }
    }),
    buildDecisionMap: vi.fn(),
  };
}

function makeRepo(): CompareRepository {
  return {
    selectWorkingDays:       vi.fn().mockResolvedValue({ working_days: [1, 2, 3, 4, 5] }),
    selectHolidays:          vi.fn().mockResolvedValue([]),
    selectDevAggregates:     vi.fn().mockResolvedValue([]),
    selectCcsTrend:          vi.fn().mockResolvedValue([]),
    selectDeveloperNames:    vi.fn().mockResolvedValue([]),
    selectProjectAggregates: vi.fn().mockResolvedValue([]),
    selectProjectNames:      vi.fn().mockResolvedValue([]),
  } as unknown as CompareRepository;
}

function makeSvc(
  states: Map<string, ConsentState>,
  repoOverrides: Partial<CompareRepository> = {},
): CompareService {
  return new CompareService({
    repo:         { ...makeRepo(), ...repoOverrides } as CompareRepository,
    redis:        { get: vi.fn().mockResolvedValue(null), set: vi.fn(), del: vi.fn().mockResolvedValue(1) } as any,
    db:           { query: vi.fn().mockResolvedValue({ rows: [] }) } as any,
    consentGuard: makeConsentGuardFromStates(states) as any,
  });
}

async function catchError(fn: () => Promise<unknown>): Promise<AppError | null> {
  try {
    await fn();
    return null;
  } catch (e) {
    return e as AppError;
  }
}

// ---------------------------------------------------------------------------
// A. "Any-non-consented blocks the whole comparison" — 5-state matrix
// RELEASE-BLOCKING
// ---------------------------------------------------------------------------

describe('RELEASE-BLOCKING: any-non-consented blocks entire comparison', () => {
  const BLOCKING_STATES: ConsentState[] = [
    'not_invited',
    'pending',
    'accepted_no_consent',
    'individual_consent_metrics_false',
    'paused',
  ];

  for (const state of BLOCKING_STATES) {
    describe(`state: ${state}`, () => {
      it('single developer with this state → COMPARISON_CONSENT_BLOCKED', async () => {
        const states = new Map([[MID_1, state]]);
        const svc = makeSvc(states);

        const err = await catchError(() =>
          svc.compareDevelopers(VIEWER as any, WS_ID, [MID_1], FROM, TO),
        );

        expect(err).not.toBeNull();
        expect(err?.code).toBe('COMPARISON_CONSENT_BLOCKED');
        expect((err?.details as any)?.blocked_by).toContain(MID_1);
      });

      it(`one ${state} among two consented → COMPARISON_CONSENT_BLOCKED (no partial)`, async () => {
        const states = new Map<string, ConsentState>([
          [MID_1, 'individual_consent_metrics_true'],
          [MID_2, state],
          [MID_3, 'individual_consent_metrics_true'],
        ]);
        const selectDevAggregates = vi.fn();
        const svc = makeSvc(states, { selectDevAggregates } as any);

        const err = await catchError(() =>
          svc.compareDevelopers(VIEWER as any, WS_ID, [MID_1, MID_2, MID_3], FROM, TO),
        );

        expect(err).not.toBeNull();
        expect(err?.code).toBe('COMPARISON_CONSENT_BLOCKED');
        // Must NOT have queried any data (would leak partial results)
        expect(selectDevAggregates).not.toHaveBeenCalled();
        // Blocked_by must name the non-consented developer specifically
        expect((err?.details as any)?.blocked_by).toContain(MID_2);
        expect((err?.details as any)?.blocked_by).not.toContain(MID_1);
        expect((err?.details as any)?.blocked_by).not.toContain(MID_3);
      });
    });
  }

  it('individual_consent_metrics_true → does NOT block', async () => {
    const states = new Map([[MID_1, 'individual_consent_metrics_true' as ConsentState]]);
    const svc = makeSvc(states);

    const err = await catchError(() =>
      svc.compareDevelopers(VIEWER as any, WS_ID, [MID_1], FROM, TO),
    );
    expect(err).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// B. Mixed consent — all combinations
// RELEASE-BLOCKING
// ---------------------------------------------------------------------------

describe('RELEASE-BLOCKING: mixed consent always blocks — no partial fulfilment', () => {
  it('2 consented + 1 not → blocked', async () => {
    const states = new Map<string, ConsentState>([
      [MID_1, 'individual_consent_metrics_true'],
      [MID_2, 'individual_consent_metrics_true'],
      [MID_3, 'accepted_no_consent'],
    ]);
    const selectDevAggregates = vi.fn();
    const svc = makeSvc(states, { selectDevAggregates } as any);

    const err = await catchError(() =>
      svc.compareDevelopers(VIEWER as any, WS_ID, [MID_1, MID_2, MID_3], FROM, TO),
    );
    expect(err?.code).toBe('COMPARISON_CONSENT_BLOCKED');
    expect(selectDevAggregates).not.toHaveBeenCalled();
  });

  it('1 consented + 2 not → all 2 non-consented listed in blocked_by', async () => {
    const states = new Map<string, ConsentState>([
      [MID_1, 'pending'],
      [MID_2, 'individual_consent_metrics_true'],
      [MID_3, 'paused'],
    ]);
    const svc = makeSvc(states);

    const err = await catchError(() =>
      svc.compareDevelopers(VIEWER as any, WS_ID, [MID_1, MID_2, MID_3], FROM, TO),
    );
    expect(err?.code).toBe('COMPARISON_CONSENT_BLOCKED');
    const blocked = (err?.details as any)?.blocked_by as string[];
    expect(blocked).toContain(MID_1);
    expect(blocked).toContain(MID_3);
    expect(blocked).not.toContain(MID_2);
  });

  it('all non-consented → all listed in blocked_by', async () => {
    const states = new Map<string, ConsentState>([
      [MID_1, 'pending'],
      [MID_2, 'not_invited'],
      [MID_3, 'individual_consent_metrics_false'],
    ]);
    const svc = makeSvc(states);

    const err = await catchError(() =>
      svc.compareDevelopers(VIEWER as any, WS_ID, [MID_1, MID_2, MID_3], FROM, TO),
    );
    expect(err?.code).toBe('COMPARISON_CONSENT_BLOCKED');
    const blocked = (err?.details as any)?.blocked_by as string[];
    expect(blocked).toHaveLength(3);
  });

  it('all consented → returns response with all 3 developers', async () => {
    const states = new Map<string, ConsentState>([
      [MID_1, 'individual_consent_metrics_true'],
      [MID_2, 'individual_consent_metrics_true'],
      [MID_3, 'individual_consent_metrics_true'],
    ]);
    const svc = makeSvc(states, {
      selectDevAggregates:  vi.fn().mockResolvedValue([]),
      selectCcsTrend:       vi.fn().mockResolvedValue([]),
      selectDeveloperNames: vi.fn().mockResolvedValue([
        { membership_id: MID_1, full_name: 'Alice' },
        { membership_id: MID_2, full_name: 'Bob' },
        { membership_id: MID_3, full_name: 'Carol' },
      ]),
    } as any);

    const result = await svc.compareDevelopers(
      VIEWER as any, WS_ID, [MID_1, MID_2, MID_3], FROM, TO,
    );
    expect(result.developers).toHaveLength(3);
  });
});

// ---------------------------------------------------------------------------
// C. /compare/periods developer subject — same blocking rule
// RELEASE-BLOCKING
// ---------------------------------------------------------------------------

describe('RELEASE-BLOCKING: comparePeriods developer — same consent rule', () => {
  const BLOCKING_STATES: ConsentState[] = [
    'not_invited',
    'pending',
    'accepted_no_consent',
    'individual_consent_metrics_false',
    'paused',
  ];

  for (const state of BLOCKING_STATES) {
    it(`state=${state} → CONSENT_NOT_GRANTED (re-thrown) or COMPARISON_CONSENT_BLOCKED`, async () => {
      const states = new Map([[MID_1, state]]);
      const svc = makeSvc(states);

      const err = await catchError(() =>
        svc.comparePeriods(
          VIEWER as any, WS_ID, 'developer', MID_1,
          { from: FROM, to: TO }, { from: '2026-05-01', to: '2026-05-31' },
        ),
      );

      // comparePeriods with single developer re-throws the consent error directly
      expect(err).not.toBeNull();
      expect(err?.code).toMatch(/^(CONSENT_NOT_GRANTED|TRACKING_PAUSED|COMPARISON_CONSENT_BLOCKED)$/);
    });
  }

  it('individual_consent_metrics_true → succeeds', async () => {
    const states = new Map([[MID_1, 'individual_consent_metrics_true' as ConsentState]]);
    const svc = makeSvc(states);

    const err = await catchError(() =>
      svc.comparePeriods(
        VIEWER as any, WS_ID, 'developer', MID_1,
        { from: FROM, to: TO }, { from: '2026-05-01', to: '2026-05-31' },
      ),
    );
    expect(err).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// D. /compare/projects — consent guard NEVER called
// RELEASE-BLOCKING
// ---------------------------------------------------------------------------

describe('RELEASE-BLOCKING: compareProjects — consent guard never called', () => {
  const ALL_STATES: ConsentState[] = [
    'not_invited',
    'pending',
    'accepted_no_consent',
    'individual_consent_metrics_false',
    'individual_consent_metrics_true',
    'paused',
  ];

  for (const state of ALL_STATES) {
    it(`state=${state} → succeeds (no consent gate on projects)`, async () => {
      // Even with a state that would block developers, projects always proceed
      const states = new Map([[MID_1, state]]);
      const consentGuard = makeConsentGuardFromStates(states);

      const svc = new CompareService({
        repo:         makeRepo(),
        redis:        { get: vi.fn().mockResolvedValue(null), set: vi.fn(), del: vi.fn().mockResolvedValue(1) } as any,
        db:           { query: vi.fn().mockResolvedValue({ rows: [] }) } as any,
        consentGuard: consentGuard as any,
      });

      const err = await catchError(() =>
        svc.compareProjects(WS_ID, [PROJ_1, '20000000-0000-0000-0000-000000000002'], FROM, TO),
      );
      expect(err).toBeNull();
      expect(consentGuard.assertCanView).not.toHaveBeenCalled();
    });
  }
});

// ---------------------------------------------------------------------------
// E. /compare/periods project subject — consent guard never called
// RELEASE-BLOCKING
// ---------------------------------------------------------------------------

describe('RELEASE-BLOCKING: comparePeriods project — consent guard never called', () => {
  it('never calls assertCanView for project subjectType', async () => {
    const consentGuard = {
      assertCanView:    vi.fn().mockRejectedValue(new AppError('CONSENT_NOT_GRANTED', {})),
      buildDecisionMap: vi.fn(),
    };

    const svc = new CompareService({
      repo:         makeRepo(),
      redis:        { get: vi.fn().mockResolvedValue(null), set: vi.fn(), del: vi.fn().mockResolvedValue(1) } as any,
      db:           { query: vi.fn().mockResolvedValue({ rows: [] }) } as any,
      consentGuard: consentGuard as any,
    });

    const err = await catchError(() =>
      svc.comparePeriods(
        VIEWER as any, WS_ID, 'project', PROJ_1,
        { from: FROM, to: TO }, { from: '2026-05-01', to: '2026-05-31' },
      ),
    );
    expect(err).toBeNull();
    expect(consentGuard.assertCanView).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// F. COMPARISON_CONSENT_BLOCKED always names blocking IDs
// ---------------------------------------------------------------------------

describe('COMPARISON_CONSENT_BLOCKED error structure', () => {
  it('error.details.blocked_by is an array of membership IDs', async () => {
    const states = new Map<string, ConsentState>([
      [MID_1, 'pending'],
      [MID_2, 'individual_consent_metrics_true'],
    ]);
    const svc = makeSvc(states);

    const err = await catchError(() =>
      svc.compareDevelopers(VIEWER as any, WS_ID, [MID_1, MID_2], FROM, TO),
    );

    expect(err?.code).toBe('COMPARISON_CONSENT_BLOCKED');
    const details = err?.details as any;
    expect(Array.isArray(details?.blocked_by)).toBe(true);
    expect(details.blocked_by).toContain(MID_1);
  });

  it('error response HTTP status should be 403 (COMPARISON_CONSENT_BLOCKED http mapping)', () => {
    expect(ERROR_CODES['COMPARISON_CONSENT_BLOCKED'].http).toBe(403);
  });
});

// ---------------------------------------------------------------------------
// G. All-consented workspace — full response
// ---------------------------------------------------------------------------

describe('all consented → full comparison succeeds', () => {
  it('compareDevelopers returns developer cards for all requested IDs', async () => {
    const states = new Map<string, ConsentState>([
      [MID_1, 'individual_consent_metrics_true'],
      [MID_2, 'individual_consent_metrics_true'],
    ]);
    const svc = makeSvc(states, {
      selectDevAggregates: vi.fn().mockResolvedValue([
        { membership_id: MID_1, total_commits: 5, lines_added: 0, lines_removed: 0, prs_opened: 0, prs_merged: 0, avg_consistency: null, intent_distribution: {} },
        { membership_id: MID_2, total_commits: 8, lines_added: 0, lines_removed: 0, prs_opened: 0, prs_merged: 0, avg_consistency: null, intent_distribution: {} },
      ]),
      selectCcsTrend: vi.fn().mockResolvedValue([]),
      selectDeveloperNames: vi.fn().mockResolvedValue([
        { membership_id: MID_1, full_name: 'Alice' },
        { membership_id: MID_2, full_name: 'Bob' },
      ]),
    } as any);

    const result = await svc.compareDevelopers(
      VIEWER as any, WS_ID, [MID_1, MID_2], FROM, TO,
    );

    expect(result.developers).toHaveLength(2);
    expect(result.developers.map((d) => d.membership_id)).toContain(MID_1);
    expect(result.developers.map((d) => d.membership_id)).toContain(MID_2);
  });
});
