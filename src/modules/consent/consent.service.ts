/**
 * ConsentService — orchestrates all developer consent lifecycle operations.
 *
 * Rules enforced here:
 * §4.4.1  Only the developer changes their own consent (CONSENT_SELF_ONLY on violation).
 * §4.5.1  Pause drops all new events at ingestion (we flip the state; ingestion checks it).
 * §4.6.2  After any consent change, callers must invalidate the consent fingerprint cache.
 * §4.7.1  Every consent change is written to audit_log in the same transaction.
 */

import { AppError } from '../../shared/errors/codes.js';
import type { DatabaseTransaction } from '../../shared/db/types.js';
import type {
  MembershipId,
  WorkspaceId,
  UserId,
  ConsentState,
} from '../../shared/types/branded.js';
import type { ConsentRepository, ConsentStateRow } from './consent.repository.js';
import type { AuditRepository }                    from '../audit/audit.repository.js';
import type { MembershipsRepository }              from '../memberships/memberships.repository.js';
import type { UpdateConsentBody }                  from './consent.schemas.js';

export class ConsentService {
  constructor(
    private readonly consentRepo:     ConsentRepository,
    private readonly membershipsRepo: MembershipsRepository,
    private readonly auditRepo:       AuditRepository,
    private readonly withTransaction: DatabaseTransaction,
  ) {}

  // ──────────────────────────────────────────────────────────────────────────
  // Read
  // ──────────────────────────────────────────────────────────────────────────

  /** Returns current consent state for a membership (no guard needed — public state). */
  async getConsentState(
    membershipId: MembershipId,
    workspaceId?: WorkspaceId,
  ): Promise<ConsentStateRow | null> {
    if (workspaceId) {
      const membership = await this.membershipsRepo.findWithConsent(membershipId);
      if (!membership || membership.workspace_id !== workspaceId) return null;
    }
    return this.consentRepo.findByMembershipId(membershipId);
  }

  /** Returns the workspace consent fingerprint for cache key construction. */
  async getFingerprint(workspaceId: WorkspaceId): Promise<string | null> {
    return this.consentRepo.getFingerprint(workspaceId);
  }

  // ──────────────────────────────────────────────────────────────────────────
  // Write — all writes are transactional with audit_log
  // ──────────────────────────────────────────────────────────────────────────

  /**
   * Update consent settings, pause, or resume tracking.
   *
   * Rules §4.4.1: actorUserId MUST match the developer's user_id.
   * Returns the updated consent state row.
   *
   * @example
   * // Developer pauses tracking
   * await consentService.updateConsent(
   *   membershipId, actorUserId,
   *   { action: 'pause' }
   * );
   *
   * @example
   * // Developer grants individual consent for metrics only
   * await consentService.updateConsent(
   *   membershipId, actorUserId,
   *   { action: 'update', metrics_consent: true, ai_narrative_consent: false }
   * );
   */
  async updateConsent(
    membershipId: MembershipId,
    actorUserId:  UserId,
    body:         UpdateConsentBody,
  ): Promise<ConsentStateRow> {
    const membership = await this.membershipsRepo.findWithConsent(membershipId);
    if (!membership) throw new AppError('MEMBERSHIP_NOT_FOUND');

    // Rules §4.4.1 — only the developer may change their own consent
    if (membership.user_id !== actorUserId) {
      throw new AppError('CONSENT_SELF_ONLY', { membershipId });
    }

    const current = membership.consent_state;
    if (!current || current === 'not_invited') {
      throw new AppError('CONSENT_NOT_GRANTED', { membershipId });
    }

    return this.withTransaction(async (tx) => {
      const priorState = await this.consentRepo.findByMembershipId(membershipId, tx);

      let newConsentState: ConsentState;
      let newMetrics      = priorState?.metrics_consent      ?? false;
      let newAiNarrative  = priorState?.ai_narrative_consent ?? false;
      let pausedAt        = priorState?.paused_at            ?? null;
      let prePauseState   = priorState?.pre_pause_state      ?? null;
      let consentGrantedAt = priorState?.consent_granted_at  ?? null;

      if (body.action === 'pause') {
        if (current === 'paused') {
          // Idempotent: already paused — no-op but still write audit
          newConsentState = 'paused';
        } else {
          newConsentState = 'paused';
          pausedAt        = new Date();
          // Snapshot the current active state so resume can restore it
          prePauseState = current as 'accepted_no_consent' | 'individual_consent';
        }
      } else if (body.action === 'resume') {
        if (current !== 'paused') {
          // Not paused — no-op
          newConsentState = current;
        } else {
          // Restore to the state before pausing; apply any new consent flags
          const restored  = priorState?.pre_pause_state ?? 'accepted_no_consent';
          newMetrics      = body.metrics_consent      ?? priorState?.metrics_consent      ?? false;
          newAiNarrative  = body.ai_narrative_consent ?? priorState?.ai_narrative_consent ?? false;
          // Recompute actual state from restored + new flags
          const anyConsent = newMetrics || newAiNarrative;
          newConsentState  = anyConsent ? 'individual_consent' : 'accepted_no_consent';
          pausedAt         = null;
          prePauseState    = null;
          if (anyConsent && !consentGrantedAt) {
            consentGrantedAt = new Date();
          }
        }
      } else {
        // action = 'update' — must not be in paused or pending state
        if (current === 'paused') {
          throw new AppError('TRACKING_PAUSED', { membershipId });
        }
        if (current === 'pending') {
          throw new AppError('CONSENT_NOT_GRANTED', { membershipId, reason: 'Invitation not yet accepted.' });
        }

        newMetrics     = body.metrics_consent      ?? priorState?.metrics_consent      ?? false;
        newAiNarrative = body.ai_narrative_consent ?? priorState?.ai_narrative_consent ?? false;
        const anyConsent = newMetrics || newAiNarrative;
        newConsentState  = anyConsent ? 'individual_consent' : 'accepted_no_consent';
        if (anyConsent && !consentGrantedAt) {
          consentGrantedAt = new Date();
        }
      }

      const updated = await this.consentRepo.upsert(
        {
          membershipId,
          state:              newConsentState,
          metricsConsent:     newMetrics,
          aiNarrativeConsent: newAiNarrative,
          invitedAt:          priorState?.invited_at         ?? null,
          acceptedAt:         priorState?.accepted_at        ?? null,
          consentGrantedAt,
          pausedAt,
          prePauseState,
        },
        tx,
      );

      // Audit log — same transaction (Rules §4.7.1)
      await this.auditRepo.insert(
        {
          workspaceId:  membership.workspace_id as WorkspaceId,
          actorUserId,
          actionType:   `consent.${body.action}`,
          targetType:   'membership',
          targetId:     membershipId,
          priorState:   priorState ? this.#toAuditSnapshot(priorState) : null,
          newState:     this.#toAuditSnapshot(updated),
          metadata:     { action: body.action },
        },
        tx,
      );

      return updated;
    });
  }

  // ──────────────────────────────────────────────────────────────────────────
  // Called by InvitationService on acceptance — creates the initial row
  // ──────────────────────────────────────────────────────────────────────────

  /**
   * Creates the initial consent_state row on invitation acceptance.
   * Called inside the acceptance transaction — tx is passed in.
   */
  async createOnAcceptance(
    membershipId:       MembershipId,
    workspaceId:        WorkspaceId,
    actorUserId:        UserId,
    metricsConsent:     boolean,
    aiNarrativeConsent: boolean,
    invitedAt:          Date | null,
    tx:                 Parameters<DatabaseTransaction>[0] extends (tx: infer T) => unknown ? T : never,
  ): Promise<ConsentStateRow> {
    const anyConsent     = metricsConsent || aiNarrativeConsent;
    const state: ConsentState = anyConsent ? 'individual_consent' : 'accepted_no_consent';
    const now             = new Date();

    const row = await this.consentRepo.upsert(
      {
        membershipId,
        state,
        metricsConsent,
        aiNarrativeConsent,
        invitedAt,
        acceptedAt:       now,
        consentGrantedAt: anyConsent ? now : null,
        pausedAt:         null,
        prePauseState:    null,
      },
      tx,
    );

    await this.auditRepo.insert(
      {
        workspaceId,
        actorUserId,
        actionType:  'consent.accepted',
        targetType:  'membership',
        targetId:    membershipId,
        priorState:  null,
        newState:    this.#toAuditSnapshot(row),
        metadata:    { metrics_consent: metricsConsent, ai_narrative_consent: aiNarrativeConsent },
      },
      tx,
    );

    return row;
  }

  // ──────────────────────────────────────────────────────────────────────────
  // Helpers
  // ──────────────────────────────────────────────────────────────────────────

  /** Serialise a consent row for audit_log.prior_state / new_state (Rules §11.6.1: no PII). */
  #toAuditSnapshot(row: ConsentStateRow): Record<string, unknown> {
    return {
      membership_id:        row.membership_id,
      state:                row.state,
      metrics_consent:      row.metrics_consent,
      ai_narrative_consent: row.ai_narrative_consent,
      updated_at:           row.updated_at?.toISOString(),
    };
  }
}
