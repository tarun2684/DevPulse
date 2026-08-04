/**
 * ConsentGuard — the cornerstone of DevPulse's privacy model (Rules §4.2).
 *
 * EVERY code path that reads or returns individual developer data MUST call
 * assertCanView() before the data is returned.  There is one guard; do not
 * re-implement consent checking inline (Rules §4.2.4).
 *
 * The guard returns a CheckedConsent token.  Repository methods that expose
 * named individual data MUST accept CheckedConsent as a parameter — the
 * compiler refuses calls that skip the guard (Rules §4.2.3).
 *
 * Rules §4.2.5: No bypass for logging, debugging, test endpoints, or admin
 * override — ever.
 */

import { AppError } from '../../shared/errors/codes.js';
import type {
  MembershipId,
  WorkspaceId,
  Role,
  ConsentScope,
  ConsentDecision,
  CheckedConsent,
} from '../../shared/types/branded.js';
import type { ConsentRepository } from './consent.repository.js';

/** Minimal viewer context required for a guard check. */
export interface ViewerContext {
  membershipId: MembershipId;
  userId:       string;
  role:         Role;
  workspaceId:  WorkspaceId;
}

export class ConsentGuard {
  constructor(private readonly consentRepo: ConsentRepository) {}

  /**
   * Assert that `viewer` may access individual data for `subjectMembershipId`
   * at the given `scope`.
   *
   * Returns a CheckedConsent token on success.
   * Throws AppError on denied access.
   *
   * Decision table (Rules §4.2.2, PRD consent master flow):
   *
   * | Subject state          | viewer = own developer | viewer = manager/admin |
   * |------------------------|------------------------|------------------------|
   * | not_invited            | CONSENT_NOT_GRANTED    | CONSENT_NOT_GRANTED    |
   * | paused                 | TRACKING_PAUSED        | TRACKING_PAUSED        |
   * | pending                | full (own data)        | aggregate_only         |
   * | accepted_no_consent    | full (own data)        | aggregate_only         |
   * | individual_consent     | full (own data)        | full if scope flag=true, else aggregate_only |
   *
   * @example
   * // In a service that returns individual metrics:
   * const checked = await consentGuard.assertCanView(viewer, subjectMembershipId, 'metrics');
   * const data = await metricsRepo.getForMember(subjectMembershipId, checked);
   */
  async assertCanView(
    viewer:               ViewerContext,
    subjectMembershipId:  MembershipId,
    scope:                ConsentScope,
  ): Promise<CheckedConsent> {
    const consentState = await this.consentRepo.findByMembershipId(subjectMembershipId);

    // no consent_states row means the developer was never invited
    if (!consentState || consentState.state === 'not_invited') {
      throw new AppError('CONSENT_NOT_GRANTED', { subjectMembershipId });
    }

    if (consentState.state === 'paused') {
      throw new AppError('TRACKING_PAUSED', { subjectMembershipId });
    }

    // Developers always see their own data in full (all active, non-paused states)
    if (viewer.membershipId === subjectMembershipId) {
      return this.#makeToken('full', subjectMembershipId, scope);
    }

    // pending or accepted_no_consent → aggregate only for managers/admins
    if (
      consentState.state === 'pending' ||
      consentState.state === 'accepted_no_consent'
    ) {
      return this.#makeToken('aggregate_only', subjectMembershipId, scope);
    }

    // individual_consent: check the specific scope flag
    if (consentState.state === 'individual_consent') {
      const scopeGranted =
        scope === 'metrics'
          ? consentState.metrics_consent
          : consentState.ai_narrative_consent;

      const decision: ConsentDecision = scopeGranted ? 'full' : 'aggregate_only';
      return this.#makeToken(decision, subjectMembershipId, scope);
    }

    // Unreachable if consent_states.state CHECK constraint is correct, but
    // TypeScript and runtime both benefit from an explicit fallback.
    return this.#makeToken('aggregate_only', subjectMembershipId, scope);
  }

  /**
   * Batch check for a workspace — returns a map of membershipId → decision
   * for a given scope.  Used by report generation and dashboard aggregation
   * to avoid N+1 guard calls.
   */
  async buildDecisionMap(
    viewer:      ViewerContext,
    membershipIds: MembershipId[],
    scope:       ConsentScope,
  ): Promise<Map<MembershipId, ConsentDecision | 'blocked'>> {
    const result = new Map<MembershipId, ConsentDecision | 'blocked'>();

    await Promise.all(
      membershipIds.map(async (mid) => {
        try {
          const checked = await this.assertCanView(viewer, mid, scope);
          result.set(mid, checked.decision);
        } catch (err) {
          if (err instanceof AppError &&
             (err.code === 'CONSENT_NOT_GRANTED' || err.code === 'TRACKING_PAUSED')) {
            result.set(mid, 'blocked');
          } else {
            throw err;
          }
        }
      }),
    );

    return result;
  }

  // Private factory — only the guard itself creates CheckedConsent tokens.
  #makeToken(
    decision:            ConsentDecision,
    subjectMembershipId: MembershipId,
    scope:               ConsentScope,
  ): CheckedConsent {
    return {
      _tag:               'CheckedConsent',
      decision,
      subjectMembershipId,
      scope,
    };
  }
}
