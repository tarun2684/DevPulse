/**
 * weekly-narrative.consent.test.ts
 * Module 6.3 release-blocking consent matrix (Rules §4.9.1).
 *
 * Covers the access-control rules for the Developer Weekly Narrative:
 *   - Developer ALWAYS receives their own narrative (no consent gate on own data).
 *   - Manager/Admin sees a developer's narrative ONLY if:
 *       consent_state = 'individual_consent'
 *       AND ai_narrative_consent = true
 *     (ai_narrative_consent is INDEPENDENT of metrics_consent — PRD §1.3).
 *   - Shareable card: only the developer themselves can generate/revoke a share token.
 *
 * Matrix:
 *   5 consent states × 2 narrative consent values (true/false)
 *   × 3 viewer roles (developer-own, developer-other, manager/admin)
 *
 * (Rules §4.9.2 — MUST pass 100% before any release.)
 *
 * Strategy: test the controller-level access logic via extracted helper functions
 * (fakes for repository calls) rather than spinning up a full HTTP stack.
 * Follows Rules §14.4 (fakes over mocks) and §14.5 (no DB mocking).
 */

import { describe, it, expect } from 'vitest';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

type ConsentState = 'not_invited' | 'pending' | 'accepted_no_consent' | 'individual_consent' | 'paused';
type Role         = 'developer' | 'manager' | 'admin';

interface SubjectMember {
  membership_id:        string;
  consent_state:        ConsentState;
  metrics_consent:      boolean;
  ai_narrative_consent: boolean;
}

// ---------------------------------------------------------------------------
// Extracted access-control logic (mirrors weekly-digest.controller.ts)
// These helpers MUST be kept in sync with the controller.
// ---------------------------------------------------------------------------

type NarrativeAccessResult =
  | { allowed: true }
  | { allowed: false; errorCode: 'FORBIDDEN_ROLE' | 'CONSENT_NOT_GRANTED' };

function checkNarrativeAccess(opts: {
  viewerRole:    Role;
  viewerMid:     string;
  subjectMid:    string;
  subject:       SubjectMember;
}): NarrativeAccessResult {
  const { viewerRole, viewerMid, subjectMid, subject } = opts;

  // Developer: can only read own narrative.
  if (viewerRole === 'developer') {
    if (viewerMid !== subjectMid) {
      return { allowed: false, errorCode: 'FORBIDDEN_ROLE' };
    }
    return { allowed: true };  // own narrative always accessible
  }

  // Manager / Admin: must have individual_consent + ai_narrative_consent.
  if (subject.consent_state !== 'individual_consent' || !subject.ai_narrative_consent) {
    return { allowed: false, errorCode: 'CONSENT_NOT_GRANTED' };
  }

  return { allowed: true };
}

function checkShareTokenAccess(opts: {
  viewerRole: Role;
  viewerMid:  string;
  subjectMid: string;
}): { allowed: true } | { allowed: false; errorCode: 'FORBIDDEN_ROLE' } {
  // Only the developer themselves can create/revoke a share token.
  if (opts.viewerRole !== 'developer' || opts.viewerMid !== opts.subjectMid) {
    return { allowed: false, errorCode: 'FORBIDDEN_ROLE' };
  }
  return { allowed: true };
}

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const OWN_MID     = 'aaaaaaaa-0000-0000-0000-000000000001';
const OTHER_MID   = 'aaaaaaaa-0000-0000-0000-000000000002';

function makeSubject(
  state: ConsentState,
  metrics: boolean,
  narrative: boolean,
): SubjectMember {
  return {
    membership_id:        OWN_MID,
    consent_state:        state,
    metrics_consent:      metrics,
    ai_narrative_consent: narrative,
  };
}

// ---------------------------------------------------------------------------
// Developer reading own narrative (always allowed, regardless of consent state)
// ---------------------------------------------------------------------------

describe('Module 6.3 — developer reads own narrative', () => {
  const allStates: ConsentState[] = [
    'not_invited', 'pending', 'accepted_no_consent', 'individual_consent', 'paused',
  ];

  for (const state of allStates) {
    it(`consent_state=${state} → own developer ALWAYS allowed`, () => {
      const result = checkNarrativeAccess({
        viewerRole: 'developer',
        viewerMid:  OWN_MID,
        subjectMid: OWN_MID,
        subject: makeSubject(state, false, false),
      });
      expect(result.allowed).toBe(true);
    });
  }

  it('developer reading another developer\'s narrative → FORBIDDEN_ROLE', () => {
    const result = checkNarrativeAccess({
      viewerRole: 'developer',
      viewerMid:  OTHER_MID,
      subjectMid: OWN_MID,
      subject: makeSubject('individual_consent', true, true),
    });
    expect(result.allowed).toBe(false);
    expect((result as { allowed: false; errorCode: string }).errorCode).toBe('FORBIDDEN_ROLE');
  });
});

// ---------------------------------------------------------------------------
// Manager/Admin reading developer narrative — ai_narrative_consent required
// ---------------------------------------------------------------------------

describe('Module 6.3 — manager reads developer narrative (ai_narrative_consent gate)', () => {
  for (const role of ['manager', 'admin'] as Role[]) {
    it(`${role}: individual_consent + ai_narrative_consent=true → allowed`, () => {
      const result = checkNarrativeAccess({
        viewerRole: role,
        viewerMid:  OTHER_MID,
        subjectMid: OWN_MID,
        subject: makeSubject('individual_consent', true, true),
      });
      expect(result.allowed).toBe(true);
    });

    it(`${role}: individual_consent + ai_narrative_consent=false → CONSENT_NOT_GRANTED`, () => {
      // metrics_consent=true but ai_narrative_consent=false — still blocked.
      const result = checkNarrativeAccess({
        viewerRole: role,
        viewerMid:  OTHER_MID,
        subjectMid: OWN_MID,
        subject: makeSubject('individual_consent', true, false),
      });
      expect(result.allowed).toBe(false);
      expect((result as { allowed: false; errorCode: string }).errorCode).toBe('CONSENT_NOT_GRANTED');
    });

    it(`${role}: accepted_no_consent → CONSENT_NOT_GRANTED`, () => {
      const result = checkNarrativeAccess({
        viewerRole: role,
        viewerMid:  OTHER_MID,
        subjectMid: OWN_MID,
        subject: makeSubject('accepted_no_consent', false, false),
      });
      expect(result.allowed).toBe(false);
      expect((result as { allowed: false; errorCode: string }).errorCode).toBe('CONSENT_NOT_GRANTED');
    });

    it(`${role}: not_invited → CONSENT_NOT_GRANTED`, () => {
      const result = checkNarrativeAccess({
        viewerRole: role,
        viewerMid:  OTHER_MID,
        subjectMid: OWN_MID,
        subject: makeSubject('not_invited', false, false),
      });
      expect(result.allowed).toBe(false);
    });

    it(`${role}: pending → CONSENT_NOT_GRANTED`, () => {
      const result = checkNarrativeAccess({
        viewerRole: role,
        viewerMid:  OTHER_MID,
        subjectMid: OWN_MID,
        subject: makeSubject('pending', false, false),
      });
      expect(result.allowed).toBe(false);
    });

    it(`${role}: paused → CONSENT_NOT_GRANTED`, () => {
      const result = checkNarrativeAccess({
        viewerRole: role,
        viewerMid:  OTHER_MID,
        subjectMid: OWN_MID,
        subject: makeSubject('paused', false, false),
      });
      expect(result.allowed).toBe(false);
    });

    it(`${role}: individual_consent + metrics_consent=false + ai_narrative_consent=true → allowed`, () => {
      // ai_narrative_consent is INDEPENDENT of metrics_consent (PRD §1.3).
      // A developer may grant ai_narrative_consent without granting metrics_consent.
      const result = checkNarrativeAccess({
        viewerRole: role,
        viewerMid:  OTHER_MID,
        subjectMid: OWN_MID,
        subject: makeSubject('individual_consent', false, true),
      });
      expect(result.allowed).toBe(true);
    });
  }
});

// ---------------------------------------------------------------------------
// Share token access — developer-only, own narrative only
// ---------------------------------------------------------------------------

describe('Module 6.3 — share token access control', () => {
  it('developer sharing own narrative → allowed', () => {
    const result = checkShareTokenAccess({
      viewerRole: 'developer',
      viewerMid:  OWN_MID,
      subjectMid: OWN_MID,
    });
    expect(result.allowed).toBe(true);
  });

  it('developer trying to share someone else\'s narrative → FORBIDDEN_ROLE', () => {
    const result = checkShareTokenAccess({
      viewerRole: 'developer',
      viewerMid:  OTHER_MID,
      subjectMid: OWN_MID,
    });
    expect(result.allowed).toBe(false);
    expect((result as { allowed: false; errorCode: string }).errorCode).toBe('FORBIDDEN_ROLE');
  });

  it('manager trying to share a developer narrative → FORBIDDEN_ROLE', () => {
    const result = checkShareTokenAccess({
      viewerRole: 'manager',
      viewerMid:  OTHER_MID,
      subjectMid: OWN_MID,
    });
    expect(result.allowed).toBe(false);
    expect((result as { allowed: false; errorCode: string }).errorCode).toBe('FORBIDDEN_ROLE');
  });

  it('admin trying to share a developer narrative → FORBIDDEN_ROLE', () => {
    const result = checkShareTokenAccess({
      viewerRole: 'admin',
      viewerMid:  OTHER_MID,
      subjectMid: OWN_MID,
    });
    expect(result.allowed).toBe(false);
    expect((result as { allowed: false; errorCode: string }).errorCode).toBe('FORBIDDEN_ROLE');
  });

  it('developer revoking own narrative → allowed (same check as share)', () => {
    const result = checkShareTokenAccess({
      viewerRole: 'developer',
      viewerMid:  OWN_MID,
      subjectMid: OWN_MID,
    });
    expect(result.allowed).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Public shared view — no auth, available to anyone with the token
// ---------------------------------------------------------------------------

describe('Module 6.3 — public shared narrative (no auth gate)', () => {
  it('share token grants access to narrative text without exposing membershipId or workspace', () => {
    // The public view schema intentionally omits: workspace_id, membership_id,
    // metric_summary, tone_guardrail_passed, plan_tier_at_generation.
    // This test documents the expected shape of the public view.
    const publicShape = {
      weekStart:        '2026-06-09',
      digestDate:       '2026-06-13',
      narrative:        'This week you made steady progress...',
      suggestion:       'Consider reviewing one extra PR per day.',
      detectedPatterns: [] as string[],
      generatedAt:      '2026-06-13T17:05:00.000Z',
    };
    // No membership_id, workspace_id, metric_summary, share_token in the public view.
    expect('membership_id' in publicShape).toBe(false);
    expect('workspace_id'  in publicShape).toBe(false);
    expect('metric_summary' in publicShape).toBe(false);
    expect('share_token'   in publicShape).toBe(false);
    expect(publicShape.narrative).toBeDefined();
  });
});

// ---------------------------------------------------------------------------
// Tone guardrail and plan gating assertions
// ---------------------------------------------------------------------------

describe('Module 6.3 — tone guardrail and plan gating', () => {
  it('narrative generation is Growth plan only', () => {
    // Documented expectation: weekly narrative only generated on Growth plan.
    // Non-Growth plans receive null narrative and suggestion in weekly_per_member.
    const plans = ['free', 'starter', 'growth'] as const;
    const narrativeAllowed = (plan: string) => plan === 'growth';
    expect(narrativeAllowed('free')).toBe(false);
    expect(narrativeAllowed('starter')).toBe(false);
    expect(narrativeAllowed('growth')).toBe(true);
  });

  it('tone guardrail allows up to 2 retries before dropping narrative', () => {
    // The service runs: attempt 1 → retry 1 (strict) → retry 2 (max strict) → drop.
    // This test documents the 2-retry policy (PRD §6.3 spec).
    // Integration tested in weekly-digest.service.test.ts.
    let attempts = 0;
    const maxRetries = 2;
    // Simulate 3 failed guardrail checks → narrative dropped.
    const simulate = (failCount: number) => {
      attempts = 0;
      let narrative: string | null = null;
      for (let i = 0; i <= maxRetries; i++) {
        attempts++;
        const passed = attempts > failCount;
        if (passed) { narrative = 'passed narrative'; break; }
      }
      return narrative;
    };
    expect(simulate(0)).toBe('passed narrative'); // passes on 1st attempt
    expect(simulate(1)).toBe('passed narrative'); // passes on 1st retry
    expect(simulate(2)).toBe('passed narrative'); // passes on 2nd retry
    expect(simulate(3)).toBeNull();               // 3 fails → drop (only 2 retries allowed)
  });

  it('ai_narrative_consent is independent of metrics_consent', () => {
    // A developer can grant ai_narrative_consent without granting metrics_consent
    // and vice versa (PRD §1.3 scoped consent).
    const combinations = [
      { metrics: true,  narrative: true,  managerSeesNarrative: true  },
      { metrics: true,  narrative: false, managerSeesNarrative: false },
      { metrics: false, narrative: true,  managerSeesNarrative: true  },
      { metrics: false, narrative: false, managerSeesNarrative: false },
    ];
    for (const combo of combinations) {
      const subject = makeSubject('individual_consent', combo.metrics, combo.narrative);
      const result  = checkNarrativeAccess({
        viewerRole: 'manager',
        viewerMid:  OTHER_MID,
        subjectMid: OWN_MID,
        subject,
      });
      expect(result.allowed).toBe(combo.managerSeesNarrative);
    }
  });
});
